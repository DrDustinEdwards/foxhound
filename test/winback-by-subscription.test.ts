import type Stripe from "stripe";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import { canceledSubscription } from "./helpers/canceled-subscription";
import { createInMemoryDb } from "./helpers/inmemory-db";

// A subscription that ends stops its own failed payment, and nothing else of the customer's.

const harness = vi.hoisted(() => ({ db: null as unknown }));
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
    invoices: { retrieve: async () => ({ status: "open" }) },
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
