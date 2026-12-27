import type Stripe from "stripe";
import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection } from "./helpers/seed";

// A connected webhook is routed only through LIVE connections.

const harness = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/money/execute", () => ({ executeMoneyWrite: vi.fn() }));

const { executeMoneyWrite } = await import("~/lib/money/execute");
const { processConnectedWebhook } = await import("~/lib/webhooks/process");

const STRIPE_X = "acct_stripe_x";
const ACCOUNT_A = "acct_a";
const RECEIVED_AT = new Date("2026-08-23T12:00:00.000Z");

let sqlite: Database.Database;

beforeEach(() => {
  const made = createInMemoryDb();
  ({ sqlite } = made);
  harness.db = made.db;
  addAccount(sqlite, { id: ACCOUNT_A });
});

const addDisconnected = () =>
  addConnection(sqlite, {
    accountId: ACCOUNT_A,
    stripeUserId: STRIPE_X,
    disconnectedAt: new Date(2_000),
  });

/** An event that classifies as "ignore", so the only thing under test is WHICH
 *  account the claim is keyed on. A processing-heavy type would drag intake and
 *  attribution into a test about one WHERE clause. */
function event(id: string): Stripe.Event {
  return {
    id,
    type: "customer.created",
    account: STRIPE_X,
    data: { object: { id: "cus_1" } },
  } as unknown as Stripe.Event;
}

function claimedAccountIds(): (string | null)[] {
  return (
    sqlite.prepare("SELECT account_id AS a FROM webhook_events ORDER BY rowid").all() as {
      a: string | null;
    }[]
  ).map((r) => r.a);
}

describe("a Stripe account with no live connection", () => {
  it("a disconnected merchant: answers but claims nothing, so the missed-event sweep replays it after a reconnect", async () => {
    // Claiming here would lose a refund, dispute or recovery that arrived while
    // the merchant was disconnected, for good.
    addDisconnected();

    const outcome = await processConnectedWebhook({} as Env, event("evt_4"), RECEIVED_AT);

    expect(outcome).toEqual({ status: "ignored", reason: "disconnected_account" });
    expect(executeMoneyWrite).not.toHaveBeenCalled();
    expect(claimedAccountIds()).toEqual([]);
  });

  it("a disconnected merchant's deauthorization is still claimed, so a replay cannot cut a new connection", async () => {
    addDisconnected();
    const deauth = {
      ...event("evt_5"),
      type: "account.application.deauthorized",
    } as unknown as Stripe.Event;

    const outcome = await processConnectedWebhook({} as Env, deauth, RECEIVED_AT);

    expect(outcome).toEqual({ status: "ignored", reason: "unknown_account" });
    expect(claimedAccountIds()).toEqual([null]);
  });

  it("a claim that fails for any reason but the unique index is an error, so Stripe retries", async () => {
    sqlite.exec("DROP TABLE webhook_events");
    const outcome = await processConnectedWebhook({} as Env, event("evt_6"), RECEIVED_AT);
    expect(outcome.status).toBe("error");
  });
});
