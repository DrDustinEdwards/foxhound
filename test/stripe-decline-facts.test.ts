import type Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";

// The decline is read off the payment's latest charge.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  paymentIntent: null as unknown,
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
    invoicePayments: {
      list: async function* () {
        yield { created: 1, payment: { payment_intent: "pi_1" } };
      },
    },
    paymentIntents: {
      retrieve: async () => {
        if (!harness.paymentIntent) throw new Error("stripe unavailable");
        return harness.paymentIntent;
      },
    },
    invoices: {
      retrieve: async () => ({ status: "open" }),
    },
  }),
  getStripe: () => {
    throw new Error("platform stripe must not be used here");
  },
}));

const { processConnectedWebhook } = await import("~/lib/webhooks/process");
const schema = await import("~/db/schema");

const ACCOUNT = "acc_decline";
const CUSTOMER = "cus_decline";
const AT = new Date("2026-10-01T00:00:00.000Z");

async function seed() {
  const { db } = createInMemoryDb();
  harness.db = db;
  await db.insert(schema.accounts).values({ id: ACCOUNT, name: "Decline Co", createdAt: AT });
  await db.insert(schema.stripeConnections).values({
    id: "conn_decline",
    accountId: ACCOUNT,
    stripeUserId: "acct_connected_decline",
    isPrimary: true,
    stripeAccessToken: "cipher",
    connectedAt: AT,
    createdAt: AT,
  });
  return db;
}

function paymentFailed(eventId: string): Stripe.Event {
  return {
    id: eventId,
    type: "invoice.payment_failed",
    account: "acct_connected_decline",
    data: {
      object: {
        id: "in_decline",
        amount_due: 5_000,
        currency: "usd",
        customer: CUSTOMER,
        customer_email: "payer@example.com",
        collection_method: "charge_automatically",
        next_payment_attempt: null,
      },
    },
  } as unknown as Stripe.Event;
}

beforeEach(() => {
  harness.paymentIntent = null;
});

describe("intake reads the decline off the latest charge", () => {
  it("takes the specific decline code, the network advice and the card, and lets the advice win", async () => {
    const db = await seed();
    harness.paymentIntent = {
      id: "pi_1",
      last_payment_error: { decline_code: "insufficient_funds" },
      latest_charge: {
        id: "ch_1",
        failure_code: "card_declined",
        outcome: {
          type: "issuer_declined",
          reason: "insufficient_funds",
          network_advice_code: "do_not_try_again",
          network_decline_code: "05",
        },
        payment_method_details: { card: { funding: "debit", brand: "visa", country: "US" } },
      },
    };

    expect(await processConnectedWebhook({} as Env, paymentFailed("evt_1"), AT)).toEqual({
      status: "applied",
    });

    const [payment] = await db.select().from(schema.failedPayments);
    expect(payment.declineCode).toBe("insufficient_funds");
    // Soft by its code, but the network said never to retry it.
    expect(payment.declineCategory).toBe("fraud");
    expect(payment.networkAdviceCode).toBe("do_not_try_again");
    expect(payment.networkDeclineCode).toBe("05");
    expect([payment.cardFunding, payment.cardBrand, payment.cardCountry]).toEqual([
      "debit",
      "visa",
      "US",
    ]);
    const steps = await db.select().from(schema.recoverySteps);
    expect(steps.some((s) => s.stepType.startsWith("retry_"))).toBe(false);
  });

  it("a Stripe read failure never blocks intake", async () => {
    const db = await seed();
    expect(await processConnectedWebhook({} as Env, paymentFailed("evt_1"), AT)).toEqual({
      status: "applied",
    });
    const [payment] = await db.select().from(schema.failedPayments);
    expect(payment.declineCategory).toBe("unknown");
    expect(payment.networkAdviceCode).toBeNull();
  });
});
