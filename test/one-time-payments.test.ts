import { eq } from "drizzle-orm";
import type Stripe from "stripe";
import { describe, expect, it } from "vitest";

import {
  ACCOUNT_ID,
  NOW,
  NOW_S,
  failed,
  harness,
  paidLater,
  payments,
  piEvent,
  pis,
  processConnectedWebhook,
  recoveries,
  schema,
  seed,
  steps,
} from "./helpers/one-time";
import { HOUR_MS } from "~/lib/constants";
import { isEmailStep } from "~/lib/recovery/schedule";

// One-time payments (no invoice behind them): taken in when they fail, recovered when the customer pays, by the same
// PaymentIntent or another way, and never chased once paid.

const { classifyStripeEvent } = await import("~/lib/webhooks/events");
const { pickSamePurchase } = await import("~/lib/webhooks/one-time-lookups");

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

  it("read a day late is dated when it failed, and its first email still waits an hour from now", async () => {
    const db = await seed();
    const failedAt = NOW_S - 86_400;
    pis.pi_1 = { status: "requires_payment_method" };
    pis.pi_guest = { status: "requires_payment_method", amount: 3100 };
    await failed("pi_1", { receipt_email: "buyer@example.com" }, failedAt);
    await failed("pi_guest", { amount: 3100 }, failedAt);
    const rows = await payments(db);
    expect(rows.map((r) => r.detectedAt.getTime())).toEqual([failedAt * 1000, failedAt * 1000]);
    const first = Math.min(...(await steps(db)).map((s) => s.scheduledAt.getTime()));
    expect(first).toBe(NOW.getTime() + HOUR_MS);
    const guest = rows.find((r) => r.stripeInvoiceId === "pi_guest");
    expect(guest?.resolvedAt).toEqual(NOW);
  });

  it("made in Checkout is the checkout kind, written to at the address the checkout collected, with its Payment Link", async () => {
    const db = await seed();
    pis.pi_co = {
      status: "requires_payment_method",
      session: { customer_details: { email: "shopper@example.com", name: "Sam Shopper" } },
    };
    pis.pi_pl = {
      status: "requires_payment_method",
      session: { customer_details: { email: "link@example.com" }, payment_link: "plink_1" },
    };
    await failed("pi_co");
    await failed("pi_pl");
    const [row, linked] = (await payments(db)).sort((a, b) =>
      a.stripeInvoiceId.localeCompare(b.stripeInvoiceId),
    );
    expect(row.kind).toBe("checkout");
    expect(row.customerEmail).toBe("shopper@example.com");
    expect(row.customerName).toBe("Sam Shopper");
    expect(row.stripePaymentLinkId).toBeNull();
    expect(linked.kind).toBe("checkout");
    expect(linked.stripePaymentLinkId).toBe("plink_1");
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

  // The history read when an account is linked (and any late delivery) sees the PaymentIntent as it is now: a
  // Checkout Session that expired after the failed attempt has canceled it.
  it("in a Payment Link checkout that has since expired is still taken in and emailed", async () => {
    const db = await seed();
    pis.pi_pl = {
      status: "canceled",
      cancellation_reason: "automatic",
      session: {
        customer_details: { email: "link@example.com" },
        status: "expired",
        payment_link: "plink_1",
      },
    };
    expect(await failed("pi_pl")).toEqual({ status: "applied" });
    const [row] = await payments(db);
    expect(row.kind).toBe("checkout");
    expect(row.status).toBe("active");
    expect(row.stripePaymentLinkId).toBe("plink_1");
    expect(row.customerEmail).toBe("link@example.com");
    expect(await steps(db)).toHaveLength(3);
  });

  it("in a plain Checkout that has since expired is taken in only while there is a page to send the customer to", async () => {
    const db = await seed();
    const expired = (cancel_url: string | null) => ({
      customer_details: { email: "shopper@example.com" },
      status: "expired",
      cancel_url,
    });
    pis.pi_back = { status: "canceled", session: expired("https://shop.example.com/cart") };
    pis.pi_gone = { status: "canceled", session: expired(null), amount: 3100 };
    pis.pi_off = {
      status: "canceled",
      session: { ...expired(null), payment_link: "plink_inactive" },
      amount: 4200,
    };
    expect(await failed("pi_back")).toEqual({ status: "applied" });
    for (const id of ["pi_gone", "pi_off"]) {
      expect(await failed(id), id).toEqual({ status: "ignored", reason: "payment_closed" });
    }
    expect((await payments(db)).map((r) => r.stripeInvoiceId)).toEqual(["pi_back"]);
  });

  it("canceled by the merchant, or in a checkout already paid, opens nothing", async () => {
    const db = await seed();
    // A merchant can cancel a Checkout PaymentIntent themselves only once it is authorized (requires_capture).
    pis.pi_void = {
      status: "canceled",
      cancellation_reason: "requested_by_customer",
      session: {
        customer_details: { email: "a@example.com" },
        status: "expired",
        payment_link: "plink_1",
      },
    };
    pis.pi_done = {
      status: "canceled",
      session: {
        customer_details: { email: "b@example.com" },
        status: "complete",
        payment_link: "plink_1",
      },
    };
    pis.pi_api = { status: "canceled", cancellation_reason: "automatic" };
    for (const id of ["pi_void", "pi_done", "pi_api"]) {
      expect(await failed(id, { receipt_email: "a@example.com" }), id).toEqual({
        status: "ignored",
        reason: "payment_closed",
      });
    }
    expect(await payments(db)).toHaveLength(0);
  });

  it.each([
    ["with no email anywhere", {}, "", NOW_S],
    [
      "while the merchant has one-time emails off",
      { oneTimeEmailsEnabled: false },
      "buyer@example.com",
      NOW_S,
    ],
    ["already more than a week old when first seen", {}, "buyer@example.com", NOW_S - 8 * 86_400],
  ] as const)(
    "%s is recorded as not recovered, with nothing to send",
    async (_case, account, email, createdS) => {
      const db = await seed(account);
      pis.pi_1 = { status: "requires_payment_method" };
      await failed("pi_1", email ? { receipt_email: email } : {}, createdS);
      const [row] = await payments(db);
      expect(row.status).toBe("failed_unrecovered");
      expect(row.customerEmail).toBe(email);
      expect(await steps(db)).toHaveLength(0);
    },
  );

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

  it("on another Stripe connection of the same account settles nothing", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    await db.insert(schema.stripeConnections).values({
      id: "conn_other",
      accountId: ACCOUNT_ID,
      stripeUserId: "acct_other",
      livemode: false,
      stripeAccessToken: "cipher",
      connectedAt: NOW,
      createdAt: NOW,
    });
    await db.update(schema.failedPayments).set({ stripeConnectionId: "conn_other" });
    pis.pi_2 = { status: "succeeded", billingEmail: "buyer@example.com" };
    expect(await paidLater("pi_2")).toEqual({ status: "ignored", reason: "no_failed_payment" });
    expect((await payments(db))[0].status).toBe("active");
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
    const { listActiveFailedPaymentIds } = await import("~/lib/webhooks/subscription-payments");
    const ended = {
      accountId: ACCOUNT_ID,
      connectionId: "conn_1",
      customerId: "cus_1",
      subscriptionId: "sub_1",
    };
    expect(await listActiveFailedPaymentIds({} as Env, ended)).toEqual([]);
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

describe("a failure whose customer has already paid another way", () => {
  it("is recorded as recovered by that payment, with no email, when its event came first or never came", async () => {
    const db = await seed();
    pis.pi_2 = { status: "succeeded", billingEmail: "buyer@example.com" };
    // The payment's own event arrives before the failure's and matches nothing.
    expect(await paidLater("pi_2")).toEqual({ status: "ignored", reason: "no_failed_payment" });
    pis.pi_1 = { status: "requires_payment_method" };
    expect(await failed("pi_1", { receipt_email: "buyer@example.com" })).toEqual({
      status: "applied",
    });
    const [row] = await payments(db);
    expect(row.status).toBe("recovered");
    expect(row.processorPaymentId).toBe("pi_2");
    expect(await steps(db)).toHaveLength(0);
    const [recovery] = await recoveries(db);
    expect(recovery.amountCents).toBe(2000);
    expect(recovery.attributionKind).toBe("stripe_baseline");
  });

  it("still opens a sequence when the other payment is someone else's, another amount, an invoice's, or refunded", async () => {
    const db = await seed();
    pis.pi_back = { status: "succeeded", billingEmail: "buyer@example.com", refunded: true };
    pis.pi_other = { status: "succeeded", billingEmail: "someone.else@example.com" };
    pis.pi_more = { status: "succeeded", billingEmail: "buyer@example.com", amount: 2500 };
    pis.pi_sub = { status: "succeeded", billingEmail: "buyer@example.com", invoice: "in_9" };
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    expect((await payments(db))[0].status).toBe("active");
    expect(await recoveries(db)).toHaveLength(0);
  });
});

describe("what is kept of an event", () => {
  it("never includes a client secret, at any depth", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", {
      receipt_email: "buyer@example.com",
      client_secret: "pi_1_secret_top",
      latest_charge: { payment_intent: { id: "pi_1", client_secret: "pi_1_secret_nested" } },
    });
    const [claimed] = await db.select().from(schema.webhookEvents);
    const stored = JSON.stringify(claimed.payload);
    expect(stored).toContain("buyer@example.com");
    expect(stored).not.toContain("secret");
  });
});
