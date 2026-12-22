import { eq } from "drizzle-orm";
import type Stripe from "stripe";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { canceledSubscription } from "./helpers/canceled-subscription";
import { createInMemoryDb, inMemoryMoneyWriter } from "./helpers/inmemory-db";

// A Stripe account linked to Foxhound account A, then (A removed, the app installed again) to a new account B: the
// history read at link time gives B the failed payments A already handled, as B's own rows. Seen red: before
// webhook_events and failed_payments were keyed per account, B's import brought in none of them.

const STRIPE_ACCOUNT = "acct_relinked";
const ACCOUNT_A = "acc_first";
const ACCOUNT_B = "acc_second";
const FAILED_AT = new Date("2026-12-11T15:00:00.000Z");
const FAILED_AT_S = Math.floor(FAILED_AT.getTime() / 1000);
const LINKED_AGAIN = new Date("2026-12-12T09:00:00.000Z");
const PAYMENTS = ["pi_1", "pi_2", "pi_3", "pi_4", "pi_5"];

const harness = vi.hoisted(() => ({
  sqlite: null as unknown,
  db: null as unknown,
  events: [] as unknown[],
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/recovery/merchant-notification.server", () => ({
  sendRecoveryNotification: async () => {},
}));
vi.mock("~/lib/stripe/encryption", () => ({ decryptToken: async () => "sk_test_connected" }));
vi.mock("~/lib/stripe/client", () => {
  const paymentIntent = (id: string) => ({
    id,
    status: "requires_payment_method",
    amount: 2000,
    amount_received: 0,
    currency: "usd",
    customer: null,
    receipt_email: `${id}@example.com`,
    latest_charge: {
      billing_details: { email: null, name: null },
      outcome: { type: "issuer_declined", reason: "insufficient_funds" },
    },
  });
  return {
    getConnectedStripe: () => ({
      events: {
        list: (args: { types: string[] }) =>
          (async function* () {
            for (const e of harness.events as Stripe.Event[])
              if (args.types.includes(e.type)) yield e;
          })(),
      },
      invoicePayments: { list: async () => ({ data: [] }) },
      paymentIntents: {
        retrieve: async (id: string) => paymentIntent(id),
        list: async () => ({ data: [] }),
      },
      checkout: { sessions: { list: async () => ({ data: [] }) } },
      customers: {
        retrieve: async (id: string) =>
          id === "cus_churned" ? { id, email: "gone@example.com", name: null } : { deleted: true },
      },
    }),
    getStripe: () => {
      throw new Error("platform stripe must not be used here");
    },
  };
});

const schema = await import("~/db/schema");
const { processConnectedWebhook } = await import("~/lib/webhooks/process");
const { backfillConnection } = await import("~/lib/webhooks/missed-events.server");
const { buildAccountScrubStatements } = await import("~/lib/auth/account-scrub.server");

type Db = ReturnType<typeof createInMemoryDb>["db"];
let db: Db;
let env: Env;

/** A failure as Stripe lists it with the merchant's own token: no `account`. */
function failure(paymentIntentId: string): Stripe.Event {
  return {
    id: `evt_${paymentIntentId}`,
    type: "payment_intent.payment_failed",
    created: FAILED_AT_S,
    livemode: true,
    data: {
      object: {
        id: paymentIntentId,
        amount: 2000,
        currency: "usd",
        receipt_email: `${paymentIntentId}@example.com`,
        last_payment_error: { decline_code: "insufficient_funds" },
      },
    },
  } as unknown as Stripe.Event;
}

/** A fresh money writer, as after the Durable Object lost its seen set: only the database can refuse a replay. */
const freshMoneyWriter = () =>
  ({
    MONEY_WRITER: inMemoryMoneyWriter(() => harness.sqlite as Database.Database).binding,
  }) as unknown as Env;

async function link(accountId: string, connectionId: string, at: Date) {
  await db.insert(schema.accounts).values({ id: accountId, name: accountId, createdAt: at });
  await db.insert(schema.stripeConnections).values({
    id: connectionId,
    accountId,
    stripeUserId: STRIPE_ACCOUNT,
    isPrimary: true,
    stripeAccessToken: "cipher",
    connectedAt: at,
    createdAt: at,
  });
}

/** Account A takes the five failures live, through the webhook, as it did on Dec 11. */
async function firstAccountHandlesThem() {
  await link(ACCOUNT_A, "conn_a", FAILED_AT);
  for (const e of harness.events as Stripe.Event[]) {
    expect(
      await processConnectedWebhook(env, { ...e, account: STRIPE_ACCOUNT }, FAILED_AT),
    ).toEqual({ status: "applied" });
  }
}

async function disconnect(accountId: string) {
  await db
    .update(schema.stripeConnections)
    .set({ disconnectedAt: LINKED_AGAIN, stripeAccessToken: null })
    .where(eq(schema.stripeConnections.accountId, accountId));
}

const rowsOf = async (accountId: string) =>
  db
    .select({ id: schema.failedPayments.stripeInvoiceId, status: schema.failedPayments.status })
    .from(schema.failedPayments)
    .where(eq(schema.failedPayments.accountId, accountId));

const claimsOf = (eventId: string) =>
  db
    .select({ account: schema.webhookEvents.accountId })
    .from(schema.webhookEvents)
    .where(eq(schema.webhookEvents.stripeEventId, eventId));

beforeEach(() => {
  // The history read replays at the real clock, and a failure over a week old is not recovered: read at the link day.
  vi.useFakeTimers({ toFake: ["Date"], now: LINKED_AGAIN });
  const mem = createInMemoryDb();
  harness.sqlite = mem.sqlite;
  harness.db = mem.db;
  db = mem.db;
  env = freshMoneyWriter();
  harness.events = PAYMENTS.map(failure);
});

afterEach(() => vi.useRealTimers());

describe("the history read when a Stripe account is linked again to a new Foxhound account", () => {
  it("gives the new account the failed payments the removed account handled (seen red)", async () => {
    await firstAccountHandlesThem();
    expect(await rowsOf(ACCOUNT_A)).toHaveLength(5);

    // A is removed as "Remove test account" removes it: scrubbed, its claims kept. Then the app is installed again.
    await db.batch(buildAccountScrubStatements(db, ACCOUNT_A, LINKED_AGAIN) as never);
    await link(ACCOUNT_B, "conn_b", LINKED_AGAIN);

    await backfillConnection(env, STRIPE_ACCOUNT, true, LINKED_AGAIN);

    const imported = await rowsOf(ACCOUNT_B);
    expect(imported.map((r) => r.id).sort()).toEqual(PAYMENTS);
    expect(imported.every((r) => r.status === "active")).toBe(true);
    expect(await claimsOf("evt_pi_1")).toEqual(
      expect.arrayContaining([{ account: ACCOUNT_A }, { account: ACCOUNT_B }]),
    );

    // Read again, it brings in nothing more.
    await backfillConnection(freshMoneyWriter(), STRIPE_ACCOUNT, true, LINKED_AGAIN);
    expect(await rowsOf(ACCOUNT_B)).toHaveLength(5);
  });

  it("gives the new account its own active rows while the earlier account's still stand", async () => {
    await firstAccountHandlesThem();
    await disconnect(ACCOUNT_A);
    await link(ACCOUNT_B, "conn_b", LINKED_AGAIN);

    await backfillConnection(env, STRIPE_ACCOUNT, true, LINKED_AGAIN);

    expect((await rowsOf(ACCOUNT_A)).map((r) => r.status)).toEqual(Array(5).fill("active"));
    expect((await rowsOf(ACCOUNT_B)).map((r) => r.status)).toEqual(Array(5).fill("active"));
  });
});

/** The rest of what a history read takes in, as Stripe lists it: a dispute and its withdrawn funds, a canceled
 *  subscription (a win-back) and a scheduled cancellation (a subscription change). */
function otherHistory(): Stripe.Event[] {
  const dispute = {
    id: "dp_1",
    object: "dispute",
    charge: "ch_1",
    payment_intent: null,
    amount: 5000,
    currency: "usd",
    reason: "fraudulent",
    status: "needs_response",
    evidence_details: { due_by: FAILED_AT_S + 14 * 86_400 },
    created: FAILED_AT_S,
  };
  const at = (id: string, type: string, object: unknown, extra: object = {}) =>
    ({
      id,
      type,
      created: FAILED_AT_S,
      livemode: true,
      data: { object, ...extra },
    }) as Stripe.Event;
  return [
    at("evt_dispute", "charge.dispute.created", dispute),
    at("evt_funds", "charge.dispute.funds_withdrawn", {
      ...dispute,
      balance_transactions: [
        {
          id: "txn_dispute",
          amount: -5000,
          fee: 1500,
          currency: "usd",
          reporting_category: "dispute",
          created: FAILED_AT_S,
        },
      ],
    }),
    at("evt_canceled", "customer.subscription.deleted", {
      ...canceledSubscription({ id: "sub_churned", customer: "cus_churned" }),
    }),
    at(
      "evt_cancel_scheduled",
      "customer.subscription.updated",
      { id: "sub_staying", customer: "cus_staying", cancel_at_period_end: true, cancel_at: null },
      { previous_attributes: { cancel_at_period_end: false } },
    ),
  ];
}

const countOf = async (
  table:
    | typeof schema.disputes
    | typeof schema.disputeBalanceTransactions
    | typeof schema.winBackSequences
    | typeof schema.subscriptionChanges,
  accountId: string,
) => (await db.select({ id: table.id }).from(table).where(eq(table.accountId, accountId))).length;

describe("the history read after the earlier account was only disconnected", () => {
  it("gives the new account its own dispute, funds, win-back and subscription change (seen red)", async () => {
    harness.events = otherHistory();
    await firstAccountHandlesThem();
    await disconnect(ACCOUNT_A);
    await link(ACCOUNT_B, "conn_b", LINKED_AGAIN);

    await backfillConnection(env, STRIPE_ACCOUNT, true, LINKED_AGAIN);

    for (const accountId of [ACCOUNT_A, ACCOUNT_B]) {
      expect(await countOf(schema.disputes, accountId)).toBe(1);
      expect(await countOf(schema.disputeBalanceTransactions, accountId)).toBe(1);
      expect(await countOf(schema.winBackSequences, accountId)).toBe(1);
      expect(await countOf(schema.subscriptionChanges, accountId)).toBe(1);
    }

    // A second read, past the Durable Object's seen set, adds nothing.
    await backfillConnection(freshMoneyWriter(), STRIPE_ACCOUNT, true, LINKED_AGAIN);
    expect(await countOf(schema.disputes, ACCOUNT_B)).toBe(1);
    expect(await countOf(schema.disputeBalanceTransactions, ACCOUNT_B)).toBe(1);
  });
});

describe("a webhook delivered twice", () => {
  it("to the same account is still a duplicate, even past the Durable Object's seen set", async () => {
    await link(ACCOUNT_B, "conn_b", FAILED_AT);
    const event = { ...failure("pi_1"), account: STRIPE_ACCOUNT };

    expect(await processConnectedWebhook(env, event, FAILED_AT)).toEqual({ status: "applied" });
    expect(await processConnectedWebhook(env, event, FAILED_AT)).toEqual({ status: "duplicate" });
    expect(await processConnectedWebhook(freshMoneyWriter(), event, FAILED_AT)).toEqual({
      status: "duplicate",
    });

    expect(await claimsOf(event.id)).toEqual([{ account: ACCOUNT_B }]);
    expect(await rowsOf(ACCOUNT_B)).toHaveLength(1);
  });

  it("with no account to route to is claimed once", async () => {
    const event = { ...failure("pi_1"), account: "acct_unknown", livemode: false };

    expect(await processConnectedWebhook(env, event, FAILED_AT)).toEqual({
      status: "ignored",
      reason: "test_mode",
    });
    expect(await processConnectedWebhook(env, event, FAILED_AT)).toEqual({ status: "duplicate" });
    expect(await claimsOf(event.id)).toEqual([{ account: null }]);
  });
});
