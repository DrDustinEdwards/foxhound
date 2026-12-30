import { describe, expect, it, vi } from "vitest";

import { sql } from "drizzle-orm";

import { accounts, stripeConnections } from "~/db/schema";

import { createInMemoryDb, inMemoryMoneyWriter } from "./helpers/inmemory-db";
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
  maxConcurrent: () => number;
} {
  let inFlight = 0;
  let maxConcurrent = 0;
  const deps: CommitterDeps = {
    hasSeen: async () => false,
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
  return { deps, maxConcurrent: () => maxConcurrent };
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

  it("no-ops a key marked before writes kept their own key row", async () => {
    let runs = 0;
    const { deps } = instrumentedDeps({
      onRun: async () => {
        runs += 1;
      },
    });
    const committer = new SerialMoneyCommitter({ ...deps, hasSeen: async (key) => key === "old" });

    const old = await committer.commit({ idempotencyKey: "old", statements: [stmt("X")] });
    expect(old.applied).toBe(false);
    expect(runs).toBe(0);
  });

  it.each([
    "outcomes.idempotency_key",
    "webhook_events.stripe_event_id, webhook_events.account_id",
    "failed_payments.account_id, failed_payments.stripe_invoice_id",
    "disputes.account_id, disputes.stripe_dispute_id",
    "dispute_balance_transactions.account_id, dispute_balance_transactions.stripe_balance_transaction_id",
    "subscription_changes.account_id, subscription_changes.stripe_event_id, subscription_changes.kind",
    "win_back_sequences.account_id, win_back_sequences.stripe_subscription_id",
  ])("reads a replay on the key %s as a no-op", async (key) => {
    const { deps } = instrumentedDeps({
      onRun: async () => {
        throw new Error(`D1_ERROR: UNIQUE constraint failed: ${key}: SQLITE_CONSTRAINT`);
      },
    });
    const result = await new SerialMoneyCommitter(deps).commit({
      idempotencyKey: "k",
      statements: [stmt("R")],
    });
    expect(result.applied).toBe(false);
  });

  it.each([
    [
      "a unique key that is a real conflict, not a replay key",
      "D1_ERROR: UNIQUE constraint failed: stripe_connections.stripe_user_id: SQLITE_CONSTRAINT",
    ],
    ["a non-constraint failure", "D1_ERROR: network blip"],
  ])("throws on %s (retryable)", async (_case, message) => {
    const { deps } = instrumentedDeps({
      onRun: async () => {
        throw new Error(message);
      },
    });
    const committer = new SerialMoneyCommitter(deps);

    await expect(
      committer.commit({ idempotencyKey: "k", statements: [stmt("C")] }),
    ).rejects.toThrow(message);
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

describe("a write's own key row", () => {
  function setup() {
    const { db, sqlite } = createInMemoryDb();
    harness.db = db;
    addAccount(sqlite);
    const { binding } = inMemoryMoneyWriter(() => sqlite);
    const env = { MONEY_WRITER: binding } as never as Env;
    const write = (accountId: string) =>
      executeMoneyWrite(env, {
        accountId,
        idempotencyKey: "rename:1",
        build: (d) => [
          d.update(accounts).set({ name: sql`coalesce(${accounts.name}, '') || '!'` }),
        ],
      });
    const nameNow = async () => (await db.select({ name: accounts.name }).from(accounts))[0].name;
    return { sqlite, env, write, nameNow };
  }

  it("refuses a replay, so a batch with no unique row of its own still lands once", async () => {
    const { write, nameNow } = setup();
    // The caller's own statement, without the key's.
    expect(await write("acct_1")).toEqual({ applied: true, changes: [1] });
    const name = await nameNow();
    expect((await write("acct_1")).applied).toBe(false);
    expect(await nameNow()).toBe(name);
    // The same key under another account's Durable Object is another write.
    expect((await write("acct_2")).applied).toBe(true);
  });

  it("goes with the data when the database is restored, so the write applies again", async () => {
    const { sqlite, write, nameNow } = setup();
    const before = await nameNow();
    await write("acct_1");
    const after = await nameNow();
    sqlite.prepare("UPDATE accounts SET name = ?").run(before);
    sqlite.exec("DELETE FROM money_write_keys");
    expect((await write("acct_1")).applied).toBe(true);
    expect(await nameNow()).toBe(after);
  });

  it("is checked first, so a replay is not read as a conflict on another key", async () => {
    const { env } = setup();
    const connect = () =>
      executeMoneyWrite(env, {
        accountId: "acct_1",
        idempotencyKey: "connect:1",
        build: (d) => [
          d.insert(stripeConnections).values({
            id: crypto.randomUUID(),
            accountId: "acct_1",
            stripeUserId: "acct_stripe",
            createdAt: new Date(),
          }),
        ],
      });
    expect((await connect()).applied).toBe(true);
    expect((await connect()).applied).toBe(false);
  });
});
