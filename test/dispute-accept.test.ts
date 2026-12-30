import type Database from "better-sqlite3";
import { oauthConnection } from "./helpers/connection";
import type Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount } from "./helpers/seed";

const harness = vi.hoisted(() => ({ db: null as unknown, seen: new Set<string>() }));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/money/execute", async () => ({
  executeMoneyWrite: (await import("./helpers/inmemory-db")).moneyWriteOn(
    () => harness.db,
    () => harness.seen,
  ),
}));

const { ACCEPT_APPROVED_MESSAGE, acceptDispute } = await import("~/lib/disputes/accept.server");

const ACCOUNT = "acct_1";
const NOW = new Date("2026-11-10T12:00:00Z");
const env = { ENCRYPTION_KEY: "ab".repeat(32) } as unknown as Env;

let sqlite: Database.Database;

beforeEach(() => {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  harness.seen = new Set();
  addAccount(sqlite, { id: ACCOUNT });
  sqlite
    .prepare(
      "INSERT INTO disputes (id, account_id, stripe_dispute_id, stripe_charge_id, amount_cents, currency, reason, status, state, created_at) VALUES ('d1', ?, 'dp_1', 'ch_1', 5000, 'usd', 'fraudulent', 'needs_response', 'pending_review', 1000)",
    )
    .run(ACCOUNT);
});

type StripeBehavior = "ok" | "fail" | "outage" | "network" | "conflict";

/** Shaped as the Stripe SDK's errors: only a definite 4xx refusal leaves the result known. */
function stripeError(behavior: Exclude<StripeBehavior, "ok">): Error {
  const shapes = {
    fail: {
      type: "StripeInvalidRequestError",
      statusCode: 400,
      message: "This dispute is already closed",
    },
    outage: {
      type: "StripeAPIError",
      statusCode: 500,
      message: "An unknown error occurred",
    },
    network: {
      type: "StripeConnectionError",
      statusCode: undefined,
      message: "Request was retried 2 times.",
    },
    conflict: {
      type: "StripeIdempotencyError",
      statusCode: 409,
      message: "There is currently another in-progress request using this Idempotent Key",
    },
  } as const;
  const shape = shapes[behavior];
  return Object.assign(new Error(shape.message), {
    type: shape.type,
    statusCode: shape.statusCode,
  });
}

function fakeStripe(behavior: StripeBehavior) {
  const closed: string[] = [];
  const keys: (string | undefined)[] = [];
  const stripe = {
    disputes: {
      close: async (id: string, _params?: unknown, options?: { idempotencyKey?: string }) => {
        keys.push(options?.idempotencyKey);
        if (behavior !== "ok") throw stripeError(behavior);
        closed.push(id);
        return { id, status: "lost" };
      },
    },
  } as unknown as Stripe;
  return { stripe, closed, keys };
}

function input(overrides: Partial<Parameters<typeof acceptDispute>[1]> = {}) {
  return {
    accountId: ACCOUNT,
    disputeId: "d1",
    stripeDisputeId: "dp_1",
    state: "pending_review",
    amountCents: 5000,
    currency: "usd",
    connection: oauthConnection("cipher"),
    acceptedAt: NOW,
    ...overrides,
  };
}

function dispute() {
  return sqlite
    .prepare(
      "SELECT state, resolved_at AS resolvedAt, resolved_fee_cents AS fee, submitted_at AS submittedAt FROM disputes WHERE id = 'd1'",
    )
    .get() as {
    state: string;
    resolvedAt: number | null;
    fee: number | null;
    submittedAt: number | null;
  };
}

function outcomes() {
  return sqlite
    .prepare(
      "SELECT account_id AS accountId, product, event_type AS type, outcome, event_data AS data FROM outcomes",
    )
    .all() as {
    accountId: string;
    product: string;
    type: string;
    outcome: string;
    data: string;
  }[];
}

describe("accept: Stripe first, then the accepted state and its outcome together", () => {
  it("closes the dispute at Stripe, resolves it lost with no fee, and records dispute_accepted", async () => {
    const { stripe, closed } = fakeStripe("ok");
    const result = await acceptDispute(env, input(), { stripe });

    expect(result).toEqual({ status: "accepted" });
    expect(closed).toEqual(["dp_1"]);
    const row = dispute();
    expect(row.state).toBe("resolved_lost");
    expect(row.resolvedAt).toBe(NOW.getTime());
    expect(row.fee).toBeNull();
    expect(row.submittedAt).toBeNull();
    const rows = outcomes();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      accountId: ACCOUNT,
      product: "disputes",
      type: "dispute_accepted",
      outcome: "accepted",
    });
    expect(JSON.parse(rows[0].data)).toEqual({ dispute_id: "dp_1" });
  });

  it("Stripe refuses: nothing is written and the merchant is told why", async () => {
    const { stripe } = fakeStripe("fail");
    const result = await acceptDispute(env, input(), { stripe });

    expect(result.status).toBe("error");
    expect(result.status === "error" && result.message).toContain("This dispute is already closed");
    expect(dispute().state).toBe("pending_review");
    expect(outcomes()).toHaveLength(0);
  });

  it("a submitted or resolved dispute is refused before Stripe is called", async () => {
    for (const state of ["submitted", "resolved_won", "resolved_lost"]) {
      const { stripe, closed } = fakeStripe("ok");
      const result = await acceptDispute(env, input({ state }), { stripe });
      expect(result.status).toBe("error");
      expect(closed).toEqual([]);
    }
    expect(outcomes()).toHaveLength(0);
  });

  it("a second accept records nothing twice, and both closes carry one key from the dispute", async () => {
    const first = fakeStripe("ok");
    const second = fakeStripe("ok");
    await acceptDispute(env, input(), { stripe: first.stripe });
    await acceptDispute(env, input(), { stripe: second.stripe });
    expect([...first.keys, ...second.keys]).toEqual(["dispute-accept:d1", "dispute-accept:d1"]);
    expect(outcomes()).toHaveLength(1);
    expect([...harness.seen]).toEqual([expect.stringContaining("d1")]);
  });
});

describe("an unknown Stripe result is never reported as a refusal", () => {
  it.each(["outage", "network", "conflict"] as const)(
    "%s: Stripe may have closed it, so the merchant is told to check Stripe, and nothing is written",
    async (behavior) => {
      const result = await acceptDispute(env, input(), {
        stripe: fakeStripe(behavior).stripe,
      });
      expect(result.status).toBe("error");
      const message = result.status === "error" ? result.message : "";
      expect(message).not.toContain("Stripe did not accept");
      expect(message).toContain("Stripe may or may not have closed this dispute");
      expect(dispute().state).toBe("pending_review");
    },
  );
});

describe("accept is refused while an approval stands", () => {
  it("an approval that landed after the caller read the dispute stops the accept, and Stripe is not called", async () => {
    const { stripe, closed } = fakeStripe("ok");
    sqlite
      .prepare(
        "INSERT INTO dispute_approvals (id, dispute_id, account_id, approved_by_email, evidence_version_hash, approved_at) VALUES ('ap_1', 'd1', ?, 'owner@alpha.test', 'h', 1000)",
      )
      .run(ACCOUNT);
    const result = await acceptDispute(env, input(), { stripe });
    expect(result).toEqual({ status: "error", message: ACCEPT_APPROVED_MESSAGE });
    expect(closed).toEqual([]);
    expect(dispute().state).toBe("pending_review");
  });
});
