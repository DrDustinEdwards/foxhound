import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection, addFailedPayment } from "./helpers/seed";

// Early fraud warnings end to end: the webhook records and notifies once; Refund asks Stripe first,
// never refunds a disputed charge, and writes nothing billable.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  seen: new Set<string>(),
  sent: [] as { to: string; subject: string; html: string }[],
  charge: { refunded: false, disputed: false },
  refunds: [] as { params: unknown; options: unknown }[],
  refundStatus: "succeeded",
  /** Make the first database read after the next commit throw. */
  failReadAfterCommit: false,
  failNextRead: false,
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => {
    if (harness.failNextRead) {
      harness.failNextRead = false;
      return {
        select: () => {
          throw new Error("D1 unavailable");
        },
      };
    }
    return harness.db;
  },
}));

vi.mock("~/lib/money/execute", async () => {
  const commit = (await import("./helpers/inmemory-db")).moneyWriteOn(
    () => harness.db,
    () => harness.seen,
  );
  return {
    executeMoneyWrite: async (...args: Parameters<typeof commit>) => {
      const result = await commit(...args);
      if (result.applied && harness.failReadAfterCommit) {
        harness.failReadAfterCommit = false;
        harness.failNextRead = true;
      }
      return result;
    },
  };
});

vi.mock("~/lib/stripe/encryption", () => ({ decryptToken: async () => "sk_test_connected" }));
// A Stripe App install's token set is sealed and refreshed by tokens.server.ts, which stripe-app-tokens.test.ts covers.
vi.mock("~/lib/stripe-app/tokens.server", () => ({ currentAccessToken: async () => "at_sandbox" }));

vi.mock("~/lib/stripe/client", () => {
  const fake = () => ({
    charges: {
      retrieve: async (id: string) => ({
        id,
        amount: 12900,
        currency: "usd",
        customer: "cus_9",
        payment_intent: "pi_9",
        billing_details: { name: "Jane Buyer", email: "jane@buyer.test" },
        refunded: harness.charge.refunded,
        disputed: harness.charge.disputed,
      }),
    },
    // The recovery link: the warned charge's payment intent paid invoice in_9.
    invoicePayments: { list: async () => ({ data: [{ invoice: "in_9" }] }) },
    refunds: {
      create: async (params: unknown, options: unknown) => {
        harness.refunds.push({ params, options });
        return { id: "re_1", amount: 9900, currency: "usd", status: harness.refundStatus };
      },
    },
  });
  return { getConnectedStripe: fake, getAccountStripe: fake };
});

const { processConnectedWebhook } = await import("~/lib/webhooks/process");
const { refundEarlyFraudWarning, runWarningAction } =
  await import("~/lib/disputes/fraud-warnings.server");

const ACCOUNT = "acct_1";
const RECEIVED = new Date("2026-11-10T12:00:00Z");

const env = {
  BETTER_AUTH_URL: "https://foxhoundapp.test",
  EMAIL: {
    send: async (m: { to: string; subject: string; html: string }) => {
      harness.sent.push(m);
      return { id: `msg_${harness.sent.length}` };
    },
  },
} as unknown as Env;

let sqlite: Database.Database;

beforeEach(() => {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  harness.seen = new Set();
  harness.sent = [];
  harness.refunds = [];
  harness.refundStatus = "succeeded";
  harness.charge = { refunded: false, disputed: false };
  harness.failReadAfterCommit = false;
  harness.failNextRead = false;
  addAccount(sqlite, {
    id: ACCOUNT,
    notificationEmail: "ops@acme.test",
    liveSendsEnabled: true,
  });
  addConnection(sqlite, { id: "c1", accountId: ACCOUNT, stripeUserId: "acct_stripe" });
  addFailedPayment(sqlite, {
    id: "fp1",
    accountId: ACCOUNT,
    stripeInvoiceId: "in_9",
    stripeCustomerId: "cus_9",
    amountCents: 12900,
    status: "recovered",
  });
});

function warningEvent(type: "created" | "updated", id: string, actionable = true) {
  return {
    id,
    type: `radar.early_fraud_warning.${type}`,
    account: "acct_stripe",
    data: {
      object: {
        id: "issfr_1",
        object: "radar.early_fraud_warning",
        charge: "ch_9",
        payment_intent: "pi_9",
        fraud_type: "made_with_stolen_card",
        actionable,
        created: Math.floor(RECEIVED.getTime() / 1000) - 3600,
      },
    },
  } as never;
}

function warningRow() {
  return sqlite
    .prepare("SELECT * FROM early_fraud_warnings WHERE stripe_warning_id = 'issfr_1'")
    .get() as Record<string, unknown>;
}

describe("intake: the webhook records the warning and tells the merchant once", () => {
  it("one row with the charge's amount and the linked recovery, one notice, nothing on a replay", async () => {
    expect(await processConnectedWebhook(env, warningEvent("created", "evt_1"), RECEIVED)).toEqual({
      status: "applied",
    });

    const row = warningRow();
    expect(row).toMatchObject({
      account_id: ACCOUNT,
      stripe_connection_id: "c1",
      stripe_charge_id: "ch_9",
      stripe_payment_intent_id: "pi_9",
      stripe_customer_id: "cus_9",
      customer_name: "Jane Buyer",
      failed_payment_id: "fp1",
      fraud_type: "made_with_stolen_card",
      actionable: 1,
      amount_cents: 12900,
      currency: "usd",
      refunded_at: null,
      dismissed_at: null,
    });

    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0].to).toBe("ops@acme.test");
    expect(harness.sent[0].subject).toBe("Early fraud warning: $129.00 from Jane Buyer");
    expect(harness.sent[0].html).toContain(
      "https://foxhoundapp.test/disputes/dashboard#early-fraud-warnings",
    );

    expect(await processConnectedWebhook(env, warningEvent("created", "evt_1"), RECEIVED)).toEqual({
      status: "duplicate",
    });
    expect(sqlite.prepare("SELECT count(*) AS n FROM early_fraud_warnings").get()).toEqual({
      n: 1,
    });
    expect(harness.sent).toHaveLength(1);
  });

  it("a failed lookup after the commit answers an error, and the redelivery still sends the notice", async () => {
    harness.failReadAfterCommit = true;
    const first = await processConnectedWebhook(env, warningEvent("created", "evt_1"), RECEIVED);
    expect(first).toMatchObject({ status: "error" });
    expect(harness.sent).toHaveLength(0);

    expect(await processConnectedWebhook(env, warningEvent("created", "evt_1"), RECEIVED)).toEqual({
      status: "duplicate",
    });
    expect(harness.sent).toHaveLength(1);
  });

  it(".updated moves actionable on the same row", async () => {
    await processConnectedWebhook(env, warningEvent("created", "evt_1"), RECEIVED);
    await processConnectedWebhook(env, warningEvent("updated", "evt_2", false), RECEIVED);
    expect(warningRow().actionable).toBe(0);
    expect(sqlite.prepare("SELECT count(*) AS n FROM early_fraud_warnings").get()).toEqual({
      n: 1,
    });
  });
});

describe("refund: Stripe first, never a disputed charge, nothing billable", () => {
  it("refunds once with the warning's idempotency key and records it, writing no fee", async () => {
    await processConnectedWebhook(env, warningEvent("created", "evt_1"), RECEIVED);
    const id = warningRow().id as string;

    const result = await refundEarlyFraudWarning(env, {
      accountId: ACCOUNT,
      warningId: id,
      now: RECEIVED,
    });
    expect(result).toEqual({ status: "refunded", refundId: "re_1", amount: "$99.00" });
    expect(harness.refunds).toEqual([
      {
        params: { charge: "ch_9", reason: "fraudulent" },
        options: { idempotencyKey: "early-fraud-warning-refund:issfr_1" },
      },
    ]);
    expect(warningRow()).toMatchObject({
      refunded_at: RECEIVED.getTime(),
      stripe_refund_id: "re_1",
    });
    expect(sqlite.prepare("SELECT count(*) AS n FROM outcomes").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT count(*) AS n FROM billing_line_items").get()).toEqual({ n: 0 });

    // A second click is refused before Stripe is asked again.
    const again = await refundEarlyFraudWarning(env, {
      accountId: ACCOUNT,
      warningId: id,
      now: RECEIVED,
    });
    expect(again).toMatchObject({ status: "error", reason: "already_refunded" });
    expect(harness.refunds).toHaveLength(1);
  });

  it.each([
    ["pending", 200, /accepted the \$99\.00 refund and is still processing it/],
    ["requires_action", 200, /is still processing it/],
    ["failed", 409, /the customer was not refunded/],
    ["canceled", 409, /the customer was not refunded/],
  ])("a refund Stripe answers as %s is never called refunded", async (state, status, says) => {
    await processConnectedWebhook(env, warningEvent("created", "evt_1"), RECEIVED);
    harness.refundStatus = state;
    const id = warningRow().id as string;
    const answer = await runWarningAction(env, ACCOUNT, "refund_warning", id);
    expect(answer.status).toBe(status);
    expect(JSON.stringify(answer.data)).toMatch(says);
    expect(warningRow().refunded_at).toBeNull();
  });

  it("a disconnected connection's kept token refunds nothing", async () => {
    await processConnectedWebhook(env, warningEvent("created", "evt_1"), RECEIVED);
    sqlite.prepare("UPDATE stripe_connections SET disconnected_at = 1").run();
    expect(
      await refundEarlyFraudWarning(env, {
        accountId: ACCOUNT,
        warningId: warningRow().id as string,
        now: RECEIVED,
      }),
    ).toMatchObject({ status: "error", reason: "no_connection" });
    expect(harness.refunds).toHaveLength(0);
  });

  it("a charge Stripe says is disputed is never refunded, and another account cannot reach the warning", async () => {
    await processConnectedWebhook(env, warningEvent("created", "evt_1"), RECEIVED);
    const id = warningRow().id as string;

    expect(
      await refundEarlyFraudWarning(env, { accountId: "acct_other", warningId: id, now: RECEIVED }),
    ).toMatchObject({
      status: "error",
      reason: "not_found",
    });

    harness.charge.disputed = true;
    expect(
      await refundEarlyFraudWarning(env, { accountId: ACCOUNT, warningId: id, now: RECEIVED }),
    ).toMatchObject({
      status: "error",
      reason: "stripe_disputed",
    });
    expect(harness.refunds).toHaveLength(0);
    expect(warningRow().refunded_at).toBeNull();
  });
});

describe("a connected account's test-mode event is claimed and ignored", () => {
  it("writes nothing and mails no one, because a live Connect endpoint gets test events too", async () => {
    const event = { ...(warningEvent("created", "evt_test") as object), livemode: false } as never;
    expect(await processConnectedWebhook(env, event, RECEIVED)).toEqual({
      status: "ignored",
      reason: "test_mode",
    });
    expect(sqlite.prepare("SELECT count(*) AS n FROM early_fraud_warnings").get()).toEqual({
      n: 0,
    });
    expect(harness.sent).toHaveLength(0);
    expect(await processConnectedWebhook(env, event, RECEIVED)).toEqual({ status: "duplicate" });
  });
});

describe("a Stripe App sandbox install's test-mode event", () => {
  it("lands only in the sandbox install's own account, never in a live merchant's", async () => {
    addAccount(sqlite, { id: "acct_sb", billingExempt: true });
    addConnection(sqlite, {
      id: "c_sb",
      accountId: "acct_sb",
      stripeUserId: "acct_sandbox",
      kind: "app",
      livemode: false,
      stripeAccessToken: "sealed",
    });
    const event = {
      ...(warningEvent("created", "evt_sb") as object),
      account: "acct_sandbox",
      livemode: false,
    } as never;
    const outcome = await processConnectedWebhook(env, event, RECEIVED);
    expect(outcome.status).not.toBe("ignored");
    expect(sqlite.prepare("SELECT account_id FROM early_fraud_warnings").all()).toEqual([
      { account_id: "acct_sb" },
    ]);
    expect(harness.sent).toHaveLength(0);
    // A live-mode event for that Stripe account has no live connection, so it is never processed.
    const live = {
      ...(warningEvent("created", "evt_sb_live") as object),
      account: "acct_sandbox",
    } as never;
    expect(await processConnectedWebhook(env, live, RECEIVED)).toMatchObject({
      status: "ignored",
    });
  });
});
