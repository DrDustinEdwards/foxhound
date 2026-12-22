import type Stripe from "stripe";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import { canceledSubscription } from "./helpers/canceled-subscription";
import { createInMemoryDb } from "./helpers/inmemory-db";

// A subscription that ends stops its own failed payment, and nothing else of the customer's.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  /** The subscription of each invoice, as Stripe answers; an invoice not listed cannot be read. */
  invoices: {} as Record<string, string | null>,
}));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/money/execute", async () => ({
  executeMoneyWrite: (await import("./helpers/inmemory-db")).moneyWriteOn(() => harness.db),
}));
vi.mock("~/lib/stripe/encryption", () => ({ decryptToken: async () => "sk_test_connected" }));
vi.mock("~/lib/stripe/client", () => ({
  getConnectedStripe: () => ({
    customers: { retrieve: async () => ({ email: "payer@example.com", name: null }) },
    invoices: {
      retrieve: async (id: string) => {
        if (!(id in harness.invoices)) throw new Error("Stripe is down");
        return {
          status: "open",
          parent: { subscription_details: { subscription: harness.invoices[id] } },
        };
      },
    },
    invoicePayments: { list: async function* () {} },
  }),
}));

const { processConnectedWebhook } = await import("~/lib/webhooks/process");
const schema = await import("~/db/schema");

const NOW = new Date("2026-08-14T00:00:00.000Z");
const PERIOD_START = NOW.getTime() / 1000;

const event = (id: string, type: string, object: object) =>
  ({
    id,
    type,
    account: "acct_1",
    created: PERIOD_START,
    data: { object },
  }) as unknown as Stripe.Event;

const failed = (subscription: string) =>
  event(`evt_failed_${subscription}`, "invoice.payment_failed", {
    id: `in_${subscription}`,
    amount_due: 5_000,
    currency: "usd",
    customer: "cus_1",
    customer_email: "payer@example.com",
    collection_method: "charge_automatically",
    next_payment_attempt: null,
    parent: { subscription_details: { subscription } },
    lines: {
      data: [
        {
          period: { start: PERIOD_START, end: PERIOD_START + 30 * 86_400 },
          parent: { subscription_item_details: { proration: false } },
        },
      ],
    },
  });
const ended = (subscription: string, overrides: object = {}) =>
  event(
    `evt_ended_${subscription}`,
    "customer.subscription.deleted",
    canceledSubscription({ id: subscription, ...overrides }),
  );

async function seed() {
  const { db } = createInMemoryDb();
  harness.db = db;
  await db.insert(schema.accounts).values({ id: "acc_1", name: "Acme", createdAt: NOW });
  await db.insert(schema.stripeConnections).values({
    id: "conn_1",
    accountId: "acc_1",
    stripeUserId: "acct_1",
    stripeAccessToken: "cipher",
    createdAt: NOW,
  });
  return db;
}
const send = (e: Stripe.Event) => processConnectedWebhook({} as Env, e, NOW);

describe("one ended subscription", () => {
  it("leaves the customer's other failed payment in recovery, and starts its own win-back", async () => {
    const db = await seed();
    await send(failed("sub_a"));
    expect(await send(ended("sub_b"))).toEqual({ status: "applied" });
    const [payment] = await db.select().from(schema.failedPayments);
    expect([payment.subscriptionId, payment.status]).toEqual(["sub_a", "active"]);
    expect(await db.select().from(schema.winBackSequences)).toHaveLength(1);
  });

  it("stops its own failed payment", async () => {
    const db = await seed();
    await send(failed("sub_a"));
    await send(failed("sub_b"));
    expect(await send(ended("sub_a"))).toEqual({ status: "ignored", reason: "involuntary_churn" });
    const rows = await db.select().from(schema.failedPayments);
    expect(Object.fromEntries(rows.map((r) => [r.subscriptionId, r.status]))).toEqual({
      sub_a: "cancelled",
      sub_b: "active",
    });
  });

  it("starts no win-back when the merchant's own system ended it, and still stops its failed payment", async () => {
    const db = await seed();
    const atOnce = { cancel_at: null, cancel_at_period_end: false };
    expect(await send(ended("sub_b", atOnce))).toEqual({
      status: "ignored",
      reason: "winback_ended_by_merchant",
    });
    expect(await db.select().from(schema.winBackSequences)).toHaveLength(0);
    await send(failed("sub_a"));
    expect(await send(ended("sub_a", atOnce))).toEqual({
      status: "ignored",
      reason: "involuntary_churn",
    });
  });

  it("is won back even when another subscription's payment was just recovered", async () => {
    const db = await seed();
    await send(failed("sub_a"));
    await db
      .update(schema.failedPayments)
      .set({ status: "recovered", resolvedAt: NOW })
      .where(eq(schema.failedPayments.subscriptionId, "sub_a"));
    expect(await send(ended("sub_b"))).toEqual({ status: "applied" });
    expect(await send(ended("sub_a"))).toEqual({ status: "ignored", reason: "recently_resolved" });
  });
});

it("a monthly invoice's sequence is planned inside its period", async () => {
  const db = await seed();
  await send(failed("sub_a"));
  const steps = await db.select().from(schema.recoverySteps);
  const last = Math.max(...steps.map((s) => s.scheduledAt.getTime()));
  expect(last).toBe(NOW.getTime() + 29 * 86_400_000);
});

describe("a failed payment from before its subscription was stored", () => {
  async function seedOld(opts: { payload: boolean; values?: object }) {
    const db = await seed();
    harness.invoices = { in_sub_a: "sub_a" };
    await send(failed("sub_a"));
    await db.update(schema.failedPayments).set({ subscriptionId: null, ...opts.values });
    if (!opts.payload) await db.update(schema.webhookEvents).set({ payload: {} });
    return db;
  }
  const state = async (db: Awaited<ReturnType<typeof seed>>) => [
    (await db.select().from(schema.failedPayments))[0].status,
    (await db.select().from(schema.winBackSequences)).length,
  ];

  it.each([
    ["the stored event", true, "sub_a"],
    ["the invoice at Stripe", false, "sub_a"],
  ] as const)("is matched by %s", async (_label, payload, subscription) => {
    const db = await seedOld({ payload });
    expect(await send(ended("sub_b"))).toEqual({ status: "applied" });
    expect(await state(db)).toEqual(["active", 1]);
    expect(await send(ended(subscription))).toEqual({
      status: "ignored",
      reason: "involuntary_churn",
    });
    expect(await state(db)).toEqual(["cancelled", 1]);
  });

  it("is matched by its customer when nothing says which subscription it was", async () => {
    const db = await seedOld({ payload: false });
    harness.invoices = {};
    await send(ended("sub_a"));
    expect(await state(db)).toEqual(["cancelled", 0]);
  });

  it("chased a moment ago, still holds back the win-back", async () => {
    const db = await seedOld({ payload: true, values: { status: "recovered", resolvedAt: NOW } });
    expect(await send(ended("sub_a"))).toEqual({ status: "ignored", reason: "recently_resolved" });
    expect(await state(db)).toEqual(["recovered", 0]);
  });
});

it("a subscription that ends takes back a new card's charge still waiting on a payment that ran out", async () => {
  const db = await seed();
  await send(failed("sub_a"));
  const [payment] = await db.select().from(schema.failedPayments);
  await db.delete(schema.recoverySteps);
  await db
    .update(schema.failedPayments)
    .set({ status: "failed_unrecovered", resolvedAt: NOW, subscriptionId: null });
  await db.insert(schema.recoverySteps).values({
    id: "newcard",
    accountId: "acc_1",
    failedPaymentId: payment.id,
    stepType: "retry_new_card",
    scheduledAt: NOW,
    paymentMethodId: "pm_new",
  });
  const step = async () => (await db.select().from(schema.recoverySteps))[0].result;
  await send(ended("sub_b"));
  expect(await step()).toBeNull();
  await send(ended("sub_a"));
  expect(await step()).toBe("cancelled");
});
