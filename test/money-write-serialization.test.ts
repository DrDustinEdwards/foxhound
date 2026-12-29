import { describe, expect, it, vi } from "vitest";

import { sql } from "drizzle-orm";

import { accounts } from "~/db/schema";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount } from "./helpers/seed";

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
const { executeMoneyWrite } = await import("~/lib/money/execute");

import {
  SerialMoneyCommitter,
  type CommitterDeps,
  type CompiledStatement,
} from "~/lib/money/serializer";

// The Durable Object is a thin adapter over SerialMoneyCommitter: writes to one account run one at a
// time, and idempotency plus the DB unique-constraint backstop hold.

/** A runBatch that records concurrency and can be made slow/failing. */
function instrumentedDeps(opts: { onRun: (stmts: CompiledStatement[]) => Promise<void> }): {
  deps: CommitterDeps;
  seen: Set<string>;
  maxConcurrent: () => number;
} {
  const seen = new Set<string>();
  let inFlight = 0;
  let maxConcurrent = 0;
  const deps: CommitterDeps = {
    hasSeen: async (k) => seen.has(k),
    markSeen: async (k) => {
      seen.add(k);
    },
    runBatch: async (stmts) => {
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      try {
        await opts.onRun(stmts);
      } finally {
        inFlight -= 1;
      }
    },
  };
  return { deps, seen, maxConcurrent: () => maxConcurrent };
}

const stmt = (sql: string): CompiledStatement => ({ sql, params: [] });

describe("SerialMoneyCommitter", () => {
  it("serializes concurrent writes to the same account (never overlaps)", async () => {
    const order: string[] = [];
    const { deps, maxConcurrent } = instrumentedDeps({
      onRun: async (stmts) => {
        order.push(`start:${stmts[0].sql}`);
        // Yield across ticks so an unserialized impl would interleave here.
        await new Promise((r) => setTimeout(r, 10));
        order.push(`end:${stmts[0].sql}`);
      },
    });
    const committer = new SerialMoneyCommitter(deps);

    // Fire three concurrently; they must run strictly in arrival order.
    await Promise.all([
      committer.commit({ idempotencyKey: "a", statements: [stmt("A")] }),
      committer.commit({ idempotencyKey: "b", statements: [stmt("B")] }),
      committer.commit({ idempotencyKey: "c", statements: [stmt("C")] }),
    ]);

    expect(maxConcurrent()).toBe(1);
    expect(order).toEqual(["start:A", "end:A", "start:B", "end:B", "start:C", "end:C"]);
  });

  it("no-ops a duplicate idempotency key without re-running the batch", async () => {
    let runs = 0;
    const { deps } = instrumentedDeps({
      onRun: async () => {
        runs += 1;
      },
    });
    const committer = new SerialMoneyCommitter(deps);

    const first = await committer.commit({ idempotencyKey: "dup", statements: [stmt("X")] });
    const second = await committer.commit({ idempotencyKey: "dup", statements: [stmt("X")] });

    expect(first.applied).toBe(true);
    expect(second.applied).toBe(false);
    expect(runs).toBe(1);
  });

  // The DB is the authority: a replay it refuses is not recorded as seen, so a true replay is refused again.
  it.each([
    "outcomes.idempotency_key",
    "webhook_events.stripe_event_id, webhook_events.account_id",
    "failed_payments.account_id, failed_payments.stripe_invoice_id",
    "disputes.account_id, disputes.stripe_dispute_id",
    "dispute_balance_transactions.account_id, dispute_balance_transactions.stripe_balance_transaction_id",
    "subscription_changes.account_id, subscription_changes.stripe_event_id, subscription_changes.kind",
    "win_back_sequences.account_id, win_back_sequences.stripe_subscription_id",
  ])("reads a replay on the key %s as a no-op, never marking it seen", async (key) => {
    const { deps, seen } = instrumentedDeps({
      onRun: async () => {
        throw new Error(`D1_ERROR: UNIQUE constraint failed: ${key}: SQLITE_CONSTRAINT`);
      },
    });
    const result = await new SerialMoneyCommitter(deps).commit({
      idempotencyKey: "k",
      statements: [stmt("R")],
    });
    expect(result.applied).toBe(false);
    expect(seen.has("k")).toBe(false);
  });

  it.each([
    [
      "a unique key that is a real conflict, not a replay key",
      "D1_ERROR: UNIQUE constraint failed: stripe_connections.stripe_user_id: SQLITE_CONSTRAINT",
    ],
    ["a non-constraint failure", "D1_ERROR: network blip"],
  ])("throws on %s and does NOT mark the key seen (retryable)", async (_case, message) => {
    const { deps, seen } = instrumentedDeps({
      onRun: async () => {
        throw new Error(message);
      },
    });
    const committer = new SerialMoneyCommitter(deps);

    await expect(
      committer.commit({ idempotencyKey: "k", statements: [stmt("C")] }),
    ).rejects.toThrow(message);
    expect(seen.has("k")).toBe(false);
  });

  it("keeps serializing after a failed commit (tail survives rejection)", async () => {
    let calls = 0;
    const { deps } = instrumentedDeps({
      onRun: async () => {
        calls += 1;
        if (calls === 1) throw new Error("boom");
      },
    });
    const committer = new SerialMoneyCommitter(deps);

    await expect(
      committer.commit({ idempotencyKey: "1", statements: [stmt("1")] }),
    ).rejects.toThrow(/boom/);
    // A subsequent commit still runs; the chain was not poisoned.
    const ok = await committer.commit({ idempotencyKey: "2", statements: [stmt("2")] });
    expect(ok.applied).toBe(true);
  });
});

describe("a write whose Durable Object lost its seen mark", () => {
  it("is refused by its own key row, so a batch with no unique row of its own still lands once", async () => {
    const { db, sqlite } = createInMemoryDb();
    harness.db = db;
    addAccount(sqlite);
    // The Durable Object as it is after a crash between the batch and markSeen: it has seen nothing.
    const committer = new SerialMoneyCommitter({
      hasSeen: async () => false,
      markSeen: async () => {},
      runBatch: async (statements) =>
        sqlite.transaction(() =>
          statements.map((s) => sqlite.prepare(s.sql).run(...(s.params as never[])).changes),
        )(),
    });
    const env = {
      MONEY_WRITER: { idFromName: (name: string) => name, get: () => committer },
    } as never as Env;
    const write = (accountId: string) =>
      executeMoneyWrite(env, {
        accountId,
        idempotencyKey: "rename:1",
        build: (d) => [
          d.update(accounts).set({ name: sql`coalesce(${accounts.name}, '') || '!'` }),
        ],
      });

    expect((await write("acct_1")).applied).toBe(true);
    const [{ name }] = await db.select({ name: accounts.name }).from(accounts);
    expect((await write("acct_1")).applied).toBe(false);
    expect(await db.select({ name: accounts.name }).from(accounts)).toEqual([{ name }]);
    // The same key under another account's Durable Object is another write.
    expect((await write("acct_2")).applied).toBe(true);
  });
});
