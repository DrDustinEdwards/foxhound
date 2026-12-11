import { eq } from "drizzle-orm";
import type Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HOUR_MS } from "~/lib/constants";
import { isBillableAttribution } from "~/lib/recovery/attribution";
import { isEmailStep } from "~/lib/recovery/schedule";

import { createInMemoryDb } from "./helpers/inmemory-db";

// One-time payments (no invoice behind them): taken in when they fail, recovered when the customer pays, by the same
// PaymentIntent or another way, and never chased once paid.

const ACCOUNT_ID = "acc_one_time";
const CONNECTION_ID = "conn_one_time";
const NOW = new Date("2026-12-10T12:00:00.000Z");
const NOW_S = Math.floor(NOW.getTime() / 1000);

interface FakePi {
  status: string;
  customer?: string | null;
  receipt_email?: string | null;
  billingEmail?: string | null;
  /** The PaymentIntent pays this invoice. */
  invoice?: string;
  session?: { customer_details?: { email?: string; name?: string } } | null;
}

const harness = vi.hoisted(() => ({
  db: null as unknown,
  seen: new Set<string>(),
  pis: {} as Record<string, unknown>,
  customers: {} as Record<string, { email: string | null; name: string | null }>,
  stripeDown: false,
}));
const pis = harness.pis as Record<string, FakePi>;

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/money/execute", () => ({
  executeMoneyWrite: async (
    _env: Env,
    write: { build: (db: unknown) => unknown[]; idempotencyKey: string },
  ): Promise<{ applied: boolean }> => {
    if (harness.seen.has(write.idempotencyKey)) return { applied: false };
    harness.seen.add(write.idempotencyKey);
    await (harness.db as { batch: (s: unknown[]) => Promise<unknown> }).batch(
      write.build(harness.db),
    );
    return { applied: true };
  },
}));

vi.mock("~/lib/recovery/merchant-notification.server", () => ({
  sendRecoveryNotification: async () => {},
}));

function fakePi(id: string): FakePi {
  if (harness.stripeDown) throw new Error("stripe is down");
  const pi = pis[id];
  if (!pi) throw new Error(`no such payment_intent ${id}`);
  return pi;
}

vi.mock("~/lib/stripe/encryption", () => ({ decryptToken: async () => "sk_test_connected" }));
vi.mock("~/lib/stripe/client", () => ({
  getConnectedStripe: () => ({
    invoicePayments: {
      list: async (params: { payment?: { payment_intent?: string } }) => {
        const invoice = fakePi(params.payment?.payment_intent ?? "").invoice;
        return { data: invoice ? [{ invoice }] : [] };
      },
    },
    paymentIntents: {
      retrieve: async (id: string) => {
        const pi = fakePi(id);
        return {
          id,
          status: pi.status,
          customer: pi.customer ?? null,
          receipt_email: pi.receipt_email ?? null,
          latest_charge: {
            billing_details: { email: pi.billingEmail ?? null, name: null },
            outcome: { type: "issuer_declined", reason: "insufficient_funds" },
            balance_transaction: { id: "txn_1", fee: 59, net: 1941, currency: "usd" },
          },
        };
      },
    },
    checkout: {
      sessions: {
        list: async (params: { payment_intent: string }) => {
          const session = fakePi(params.payment_intent).session;
          return { data: session ? [session] : [] };
        },
      },
    },
    customers: {
      retrieve: async (id: string) => harness.customers[id] ?? { deleted: true },
    },
  }),
  getStripe: () => {
    throw new Error("platform stripe must not be used here");
  },
}));

const { processConnectedWebhook } = await import("~/lib/webhooks/process");
const { classifyStripeEvent } = await import("~/lib/webhooks/events");
const { pickSamePurchase } = await import("~/lib/webhooks/one-time-lookups");
const { holdOneTimeEmail } = await import("~/lib/cron/one-time-guard");
const schema = await import("~/db/schema");

let eventSeq = 0;
function piEvent(
  type: "payment_failed" | "succeeded" | "canceled",
  id: string,
  object: Record<string, unknown> = {},
  createdS = NOW_S,
): Stripe.Event {
  eventSeq += 1;
  return {
    id: `evt_${eventSeq}`,
    type: `payment_intent.${type}`,
    account: "acct_connected_1",
    created: createdS,
    data: { object: { id, amount: 2000, amount_received: 2000, currency: "usd", ...object } },
  } as unknown as Stripe.Event;
}

const failed = (id: string, object: Record<string, unknown> = {}, createdS = NOW_S) =>
  processConnectedWebhook({} as Env, piEvent("payment_failed", id, object, createdS), NOW);
const paidLater = (id: string, object: Record<string, unknown> = {}) =>
  processConnectedWebhook(
    {} as Env,
    piEvent("succeeded", id, object, NOW_S + 600),
    new Date(NOW.getTime() + 600_000),
  );

async function seed(account: Partial<typeof schema.accounts.$inferInsert> = {}) {
  const { db } = createInMemoryDb();
  harness.db = db;
  await db.insert(schema.accounts).values({
    id: ACCOUNT_ID,
    name: "One Time Co",
    createdAt: NOW,
    ...account,
  });
  await db.insert(schema.stripeConnections).values({
    id: CONNECTION_ID,
    accountId: ACCOUNT_ID,
    stripeUserId: "acct_connected_1",
    isPrimary: true,
    stripeAccessToken: "cipher",
    connectedAt: NOW,
    createdAt: NOW,
  });
  return db;
}
type Db = Awaited<ReturnType<typeof seed>>;
const payments = (db: Db) => db.select().from(schema.failedPayments);
const steps = (db: Db) => db.select().from(schema.recoverySteps);
const recoveries = (db: Db) => db.select().from(schema.recoveredPayments);

beforeEach(() => {
  harness.db = null;
  harness.seen = new Set<string>();
  harness.stripeDown = false;
  for (const key of Object.keys(pis)) delete pis[key];
  harness.customers = {};
});

describe("a one-time payment fails", () => {
  it("is recorded on its PaymentIntent with three emails, the first an hour out, and no retry", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    const outcome = await failed("pi_1", {
      receipt_email: "buyer@example.com",
      last_payment_error: { decline_code: "insufficient_funds" },
    });
    expect(outcome).toEqual({ status: "applied" });
    const [row] = await payments(db);
    expect(row.kind).toBe("payment");
    expect(row.stripeInvoiceId).toBe("pi_1");
    expect(row.status).toBe("active");
    expect(row.customerEmail).toBe("buyer@example.com");
    expect(row.stripeCustomerId).toBe("");
    expect(row.amountCents).toBe(2000);
    expect(row.declineCategory).toBe("soft");
    const planned = await steps(db);
    expect(planned).toHaveLength(3);
    expect(planned.every((s) => isEmailStep(s.stepType))).toBe(true);
    const first = Math.min(...planned.map((s) => s.scheduledAt.getTime()));
    expect(first).toBe(NOW.getTime() + HOUR_MS);
  });

  it("made in Checkout is the checkout kind, written to at the address the checkout collected", async () => {
    const db = await seed();
    pis.pi_co = {
      status: "requires_payment_method",
      session: { customer_details: { email: "shopper@example.com", name: "Sam Shopper" } },
    };
    await failed("pi_co");
    const [row] = await payments(db);
    expect(row.kind).toBe("checkout");
    expect(row.customerEmail).toBe("shopper@example.com");
    expect(row.customerName).toBe("Sam Shopper");
  });

  it("falls back to the Stripe customer's email", async () => {
    const db = await seed();
    pis.pi_cus = { status: "requires_payment_method", customer: "cus_1" };
    harness.customers.cus_1 = { email: "known@example.com", name: "Known Person" };
    await failed("pi_cus", { customer: "cus_1" });
    const [row] = await payments(db);
    expect(row.stripeCustomerId).toBe("cus_1");
    expect(row.customerEmail).toBe("known@example.com");
  });

  it("that pays an invoice is left to the invoice events", async () => {
    const db = await seed();
    pis.pi_inv = { status: "requires_payment_method", invoice: "in_1" };
    expect(await failed("pi_inv", { receipt_email: "a@example.com" })).toEqual({
      status: "ignored",
      reason: "invoice_payment",
    });
    expect(await payments(db)).toHaveLength(0);
  });

  it("already paid or canceled by the time the event arrives opens nothing", async () => {
    const db = await seed();
    pis.pi_late = { status: "succeeded" };
    expect(await failed("pi_late", { receipt_email: "a@example.com" })).toEqual({
      status: "ignored",
      reason: "payment_closed",
    });
    expect(await payments(db)).toHaveLength(0);
  });

  it("with no email anywhere is recorded as not recovered, with nothing to send", async () => {
    const db = await seed();
    pis.pi_guest = { status: "requires_payment_method" };
    await failed("pi_guest");
    const [row] = await payments(db);
    expect(row.status).toBe("failed_unrecovered");
    expect(row.customerEmail).toBe("");
    expect(await steps(db)).toHaveLength(0);
  });

  it("is recorded but not emailed while the merchant has one-time emails off", async () => {
    const db = await seed({ oneTimeEmailsEnabled: false });
    pis.pi_off = { status: "requires_payment_method" };
    await failed("pi_off", { receipt_email: "buyer@example.com" });
    const [row] = await payments(db);
    expect(row.status).toBe("failed_unrecovered");
    expect(await steps(db)).toHaveLength(0);
  });

  it("that is already more than a week old when first seen is recorded but not emailed", async () => {
    const db = await seed();
    pis.pi_old = { status: "requires_payment_method" };
    await failed("pi_old", { receipt_email: "buyer@example.com" }, NOW_S - 8 * 86_400);
    expect((await payments(db))[0].status).toBe("failed_unrecovered");
    expect(await steps(db)).toHaveLength(0);
  });

  it("a second failure of the same PaymentIntent is the same debt, never a second row", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    expect(await failed("pi_1", { receipt_email: "buyer@example.com" })).toEqual({
      status: "ignored",
      reason: "duplicate_attempt",
    });
    expect(await payments(db)).toHaveLength(1);
    expect(await steps(db)).toHaveLength(3);
  });

  it("leaves the event unclaimed when Stripe cannot be read, so it is delivered again", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    harness.stripeDown = true;
    const outcome = await failed("pi_1", { receipt_email: "buyer@example.com" });
    expect(outcome.status).toBe("error");
    expect(await payments(db)).toHaveLength(0);
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(0);
  });
});

describe("the customer pays", () => {
  it("on the same PaymentIntent: recovered, free when no Foxhound email was involved", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    pis.pi_1.status = "succeeded";
    expect(await paidLater("pi_1")).toEqual({ status: "applied" });
    const [row] = await payments(db);
    expect(row.status).toBe("recovered");
    const [recovery] = await recoveries(db);
    expect(recovery.amountCents).toBe(2000);
    expect(recovery.attributionKind).toBe("stripe_baseline");
    expect(recovery.stripeFeeCents).toBe(59);
  });

  it("after clicking a Foxhound email: recovered and attributed to that email, which is what carries the fee", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    const [email] = await steps(db);
    // The customer clicked the first email a minute before paying.
    await db
      .update(schema.recoverySteps)
      .set({ clickedAt: new Date(NOW.getTime() + 540_000) })
      .where(eq(schema.recoverySteps.id, email.id));
    pis.pi_1.status = "succeeded";
    expect(await paidLater("pi_1")).toEqual({ status: "applied" });
    const [recovery] = await recoveries(db);
    expect(recovery.attributionKind).toBe("email_engaged");
    expect(recovery.amountCents).toBe(2000);
    // That kind is on the billing allow-list; a payment nobody clicked for is not.
    expect(isBillableAttribution(recovery.attributionKind)).toBe(true);
    expect(isBillableAttribution("stripe_baseline")).toBe(false);
  });

  it("another way, as the same Stripe customer for the same amount: recovered, and the paying payment remembered", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method", customer: "cus_1" };
    harness.customers.cus_1 = { email: "known@example.com", name: null };
    await failed("pi_1", { customer: "cus_1" });
    pis.pi_2 = { status: "succeeded", customer: "cus_1" };
    expect(await paidLater("pi_2", { customer: "cus_1" })).toEqual({ status: "applied" });
    const [row] = await payments(db);
    expect(row.status).toBe("recovered");
    expect(row.stripeInvoiceId).toBe("pi_1");
    expect(row.processorPaymentId).toBe("pi_2");
  });

  it("another way as a guest: matched on the email of the card that paid", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", { receipt_email: "Buyer@Example.com" });
    pis.pi_2 = { status: "succeeded", billingEmail: "buyer@example.com" };
    expect(await paidLater("pi_2")).toEqual({ status: "applied" });
    expect((await payments(db))[0].status).toBe("recovered");
  });

  it("a different amount, or a different person, settles nothing", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    pis.pi_2 = { status: "succeeded", billingEmail: "buyer@example.com" };
    expect(await paidLater("pi_2", { amount: 2500, amount_received: 2500 })).toEqual({
      status: "ignored",
      reason: "no_failed_payment",
    });
    pis.pi_3 = { status: "succeeded", billingEmail: "someone.else@example.com" };
    expect(await paidLater("pi_3")).toEqual({ status: "ignored", reason: "no_failed_payment" });
    expect((await payments(db))[0].status).toBe("active");
    expect(await recoveries(db)).toHaveLength(0);
  });

  it("the same amount from the same customer more than two weeks on is a new purchase, not this one paid", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method", customer: "cus_1" };
    harness.customers.cus_1 = { email: "known@example.com", name: null };
    await failed("pi_1", { customer: "cus_1" });
    const DAY_S = 86_400;
    const paidAfter = (id: string, days: number) =>
      processConnectedWebhook(
        {} as Env,
        piEvent("succeeded", id, { customer: "cus_1" }, NOW_S + days * DAY_S),
        new Date(NOW.getTime() + days * DAY_S * 1000),
      );
    pis.pi_2 = { status: "succeeded", customer: "cus_1" };
    expect(await paidAfter("pi_2", 15)).toEqual({ status: "ignored", reason: "no_failed_payment" });
    expect(await recoveries(db)).toHaveLength(0);
    pis.pi_3 = { status: "succeeded", customer: "cus_1" };
    expect(await paidAfter("pi_3", 13)).toEqual({ status: "applied" });
    expect((await payments(db))[0].processorPaymentId).toBe("pi_3");
  });

  it("an invoice payment of the same amount by the same customer settles nothing", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method", customer: "cus_1" };
    harness.customers.cus_1 = { email: "known@example.com", name: null };
    await failed("pi_1", { customer: "cus_1" });
    pis.pi_sub = { status: "succeeded", customer: "cus_1", invoice: "in_9" };
    expect(await paidLater("pi_sub", { customer: "cus_1" })).toEqual({
      status: "ignored",
      reason: "invoice_payment",
    });
    expect((await payments(db))[0].status).toBe("active");
  });

  it("a payment on an account with nothing owed costs no Stripe read and keeps no payload", async () => {
    const db = await seed();
    harness.stripeDown = true;
    expect(await paidLater("pi_any", { receipt_email: "someone@example.com" })).toEqual({
      status: "ignored",
      reason: "no_failed_payment",
    });
    const [claimed] = await db.select().from(schema.webhookEvents);
    expect(JSON.stringify(claimed)).not.toContain("someone@example.com");
  });

  it("a payment with no email and no customer on either side is never matched on amount alone", () => {
    const candidates = [{ id: "fp_1", stripeCustomerId: "", customerEmail: "" }];
    expect(pickSamePurchase(candidates, { customerId: null, email: null })).toBeNull();
    expect(pickSamePurchase(candidates, { customerId: null, email: "" })).toBeNull();
  });

  it("a recovered one-time payment later refunded is found by the payment that paid it", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method", customer: "cus_1" };
    harness.customers.cus_1 = { email: "known@example.com", name: null };
    await failed("pi_1", { customer: "cus_1" });
    pis.pi_2 = { status: "succeeded", customer: "cus_1" };
    await paidLater("pi_2", { customer: "cus_1" });
    const refund = {
      id: "evt_refund",
      type: "charge.refunded",
      account: "acct_connected_1",
      created: NOW_S + 900,
      data: { object: { refunded: true, amount_refunded: 2000, payment_intent: "pi_2" } },
    } as unknown as Stripe.Event;
    expect(
      await processConnectedWebhook({} as Env, refund, new Date(NOW.getTime() + 900_000)),
    ).toEqual({ status: "applied" });
    const [recovery] = await recoveries(db);
    expect(recovery.refundedAt).not.toBeNull();
    expect(recovery.refundedCents).toBe(2000);
  });
});

describe("the payment is canceled", () => {
  const canceled = (id: string) =>
    processConnectedWebhook({} as Env, piEvent("canceled", id, {}, NOW_S + 60), NOW);

  it("stops the recovery of a payment made outside Checkout", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    expect(await canceled("pi_1")).toEqual({ status: "applied" });
    expect((await payments(db))[0].status).not.toBe("active");
  });

  it("leaves a Checkout payment alone: its session expiring cancels the PaymentIntent, not the sale", async () => {
    const db = await seed();
    pis.pi_co = {
      status: "requires_payment_method",
      session: { customer_details: { email: "shopper@example.com" } },
    };
    await failed("pi_co");
    expect(await canceled("pi_co")).toEqual({ status: "ignored", reason: "nothing_to_stop" });
    expect((await payments(db))[0].status).toBe("active");
  });
});

describe("a subscription ends while a one-time payment is being recovered", () => {
  it("is not read as involuntary churn, and the one-time recovery keeps running", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method", customer: "cus_1" };
    harness.customers.cus_1 = { email: "known@example.com", name: null };
    await failed("pi_1", { customer: "cus_1" });
    const { listActiveFailedPaymentIds } = await import("~/lib/webhooks/lookups");
    expect(await listActiveFailedPaymentIds({} as Env, ACCOUNT_ID, "cus_1")).toEqual([]);
    expect((await payments(db))[0].status).toBe("active");
  });
});

describe("classifying PaymentIntent events", () => {
  it("reads the failure's email from the receipt address, then the declined card's billing email", () => {
    const withBilling = classifyStripeEvent(
      piEvent("payment_failed", "pi_1", {
        last_payment_error: {
          code: "card_declined",
          decline_code: "expired_card",
          payment_method: { billing_details: { email: "card@example.com", name: "Card Holder" } },
        },
      }),
    );
    expect(withBilling).toMatchObject({
      kind: "one_time_failed",
      paymentIntentId: "pi_1",
      customerEmail: "card@example.com",
      customerName: "Card Holder",
      declineCode: "expired_card",
      amountCents: 2000,
    });
  });

  it("ignores a failure for nothing", () => {
    expect(classifyStripeEvent(piEvent("payment_failed", "pi_0", { amount: 0 }))).toEqual({
      kind: "ignore",
      reason: "zero_amount",
    });
  });
});

describe("the check before a one-time payment email is sent", () => {
  const connection = {
    kind: "oauth",
    stripeUserId: "acct_connected_1",
    stripeAccessToken: "c",
    livemode: true,
  };
  const row = (kind: string) => ({ kind, invoiceId: "pi_1", connection }) as never;

  it("holds the email once the payment has gone through, and sends while it is still owed", async () => {
    pis.pi_1 = { status: "succeeded" };
    expect(await holdOneTimeEmail({} as Env, row("payment"))).toBe(true);
    pis.pi_1.status = "requires_payment_method";
    expect(await holdOneTimeEmail({} as Env, row("checkout"))).toBe(false);
  });

  it("holds when Stripe cannot be read, and never holds an invoice's email", async () => {
    harness.stripeDown = true;
    expect(await holdOneTimeEmail({} as Env, row("payment"))).toBe(true);
    expect(await holdOneTimeEmail({} as Env, row("invoice"))).toBe(false);
    expect(await holdOneTimeEmail({} as Env, row("hand_paid_invoice"))).toBe(false);
  });
});
