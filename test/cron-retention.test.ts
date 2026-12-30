import type Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";

import {
  accountEvents,
  adminApiCalls,
  mcpCalls,
  aiCalls,
  aiCallsMonthly,
  emailSends,
  engagementEvents,
  healthScoreHistory,
  predictions,
  webhookEvents,
} from "~/db/schema";
import type { AiCallRow } from "~/lib/cron/retention";
import { D1_MAX_BOUND_PARAMS } from "@dustinedwards/site-runtime/d1";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addCustomer } from "./helpers/seed";

// Retention sweeps must stay under D1's bound-parameter ceiling. better-sqlite3's limit is far higher, so the assertion is on
// the SQL production would send, captured off the driver.

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const retention = await import("~/lib/cron/retention");
type SweeperName = Extract<keyof typeof retention, `sweep${string}`>;

/** Well above D1's bound-parameter ceiling. */
const N = 417;
/** Older than every retention window, the longest of which is 365 days. */
const AGED = new Date("2020-01-01T00:00:00.000Z");
/** Inside every window, so these rows must SURVIVE the sweep. */
const FRESH = new Date();
const FRESH_COUNT = 3;

type TestDb = ReturnType<typeof createInMemoryDb>["db"];

/** Insert in chunks so seeding never trips a parameter limit. */
async function insertMany(
  db: TestDb,
  table: Parameters<TestDb["insert"]>[0],
  rows: Record<string, unknown>[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += 40) {
    await db.insert(table).values(rows.slice(i, i + 40) as never);
  }
}

/** Capture every SQL string the driver is asked to prepare. Installed after seeding. */
function captureStatements(sqlite: Database.Database): string[] {
  const captured: string[] = [];
  const original = sqlite.prepare.bind(sqlite);
  (sqlite as unknown as { prepare: (s: string) => unknown }).prepare = (source: string) => {
    captured.push(source);
    return original(source);
  };
  return captured;
}

const placeholders = (sql: string) => (sql.match(/\?/g) ?? []).length;
const deletesIn = (captured: string[]) => captured.filter((s) => /^\s*delete/i.test(s));

interface SweeperCase {
  table: Parameters<TestDb["insert"]>[0];
  row: (tag: string, i: number, when: Date) => Record<string, unknown>;
}

const SWEEPERS: Record<string, SweeperCase> = {
  sweepEngagementEvents: {
    table: engagementEvents,
    row: (tag, _i, when) => ({
      id: tag,
      eventType: "click",
      idempotencyKey: tag,
      occurredAt: when,
      createdAt: when,
    }),
  },
  sweepEmailSends: {
    table: emailSends,
    row: (tag, _i, when) => ({ id: tag, status: "sent", createdAt: when }),
  },
  sweepWebhookEvents: {
    table: webhookEvents,
    row: (tag, _i, when) => ({
      id: tag,
      stripeEventId: tag,
      eventType: "invoice.payment_failed",
      receivedAt: when,
      payload: {},
    }),
  },
  sweepHealthScoreHistory: {
    table: healthScoreHistory,
    row: (tag, i, when) => ({
      id: tag,
      accountId: "acct_1",
      customerContextId: "cc_cus_1",
      stripeCustomerId: `cus_${i}`,
      recordedAt: when,
      healthScore: 50,
      healthFactors: {},
      scoreSource: "deterministic",
    }),
  },
  sweepPredictions: {
    table: predictions,
    row: (tag, i, when) => ({
      id: tag,
      accountId: "acct_1",
      stripeCustomerId: `cus_${i}`,
      score: 50,
      horizonDays: 30,
      predictedAt: when,
    }),
  },
  sweepAccountEvents: {
    table: accountEvents,
    row: (tag, _i, when) => ({
      id: tag,
      accountId: "acct_1",
      type: "payment.failed",
      subjectId: "fp_1",
      occurredAt: when,
    }),
  },
  sweepAdminApiCalls: {
    table: adminApiCalls,
    row: (tag, _i, when) => ({
      id: tag,
      actorEmail: "admin@example.com",
      apiKeyId: "key_1",
      method: "POST",
      path: "/pause",
      status: 200,
      createdAt: when,
    }),
  },
  sweepMcpCalls: {
    table: mcpCalls,
    row: (tag, _i, when) => ({
      id: tag,
      accountId: "acct_1",
      apiKeyId: "key_1",
      tool: "foxhound_get_overview",
      outcome: "ok",
      createdAt: when,
    }),
  },
  sweepAiCalls: {
    table: aiCalls,
    row: (tag, _i, when) => ({
      id: tag,
      source: "narrative",
      model: "claude-haiku-4-5",
      promptTokens: 10,
      completionTokens: 5,
      costCents: 1,
      currency: "usd",
      createdAt: when,
    }),
  },
};

/** A database with the parents the rows point at (foreign keys are enforced). */
function createSweepDb() {
  const made = createInMemoryDb();
  harness.db = made.db;
  addAccount(made.sqlite);
  addCustomer(made.sqlite);
  return made;
}

const seed = (db: TestDb, { table, row }: SweeperCase, n: number, when: Date) =>
  insertMany(
    db,
    table,
    Array.from({ length: n }, (_, i) => row(`r_${when.getTime()}_${i}`, i, when)),
  );

describe("sweepEmailSends and the events that point at a send", () => {
  it("leaves a due send alone while a younger event still references it, and takes it once that is gone", async () => {
    const { db } = createInMemoryDb();
    harness.db = db;
    const send = { id: "es_due", status: "sent", createdAt: AGED };
    await insertMany(db, emailSends, [send]);
    // An open that arrived after the send, so it is not yet old enough to sweep.
    await insertMany(db, engagementEvents, [
      {
        id: "ee_young",
        eventType: "open",
        idempotencyKey: "k_young",
        emailSendId: "es_due",
        occurredAt: FRESH,
        createdAt: FRESH,
      },
    ]);

    // One referenced row must not fail the batch (the foreign key has no ON DELETE).
    expect((await retention.sweepEmailSends({} as Env)).rowsProcessed).toBe(0);
    await db.delete(engagementEvents);
    expect((await retention.sweepEmailSends({} as Env)).rowsProcessed).toBe(1);
  });
});

describe("retention sweeps", () => {
  it("every exported sweep* is exercised here, and nothing here is a phantom", () => {
    const exported = Object.keys(retention)
      .filter((k) => k.startsWith("sweep"))
      .sort();
    expect(Object.keys(SWEEPERS).sort()).toEqual(exported);
  });

  for (const [name, sweeper] of Object.entries(SWEEPERS)) {
    it(`${name} sweeps ${N} aged rows within D1's ${D1_MAX_BOUND_PARAMS} bound parameters`, async () => {
      const { sqlite, db } = createSweepDb();
      await seed(db, sweeper, N, AGED);
      await seed(db, sweeper, FRESH_COUNT, FRESH);

      const captured = captureStatements(sqlite);
      const result = await retention[name as SweeperName]({} as Env);

      // It really did the work, so the ceiling assertion is not passing on a no-op sweep.
      expect(result.rowsProcessed).toBe(N);
      expect(deletesIn(captured).length).toBeGreaterThan(0);
      expect(Math.max(...captured.map(placeholders))).toBeLessThanOrEqual(D1_MAX_BOUND_PARAMS);
    });
  }

  it("sweepAiCalls aggregates into monthly buckets and removes every aged row", async () => {
    // Aggregate and delete are one batch, so a partial delete can never leave rows counted but
    // undeleted.
    const { db } = createSweepDb();
    await seed(db, SWEEPERS.sweepAiCalls, N, AGED);

    await retention.sweepAiCalls({} as Env);

    expect(await db.select().from(aiCalls)).toHaveLength(0);
    const monthly = await db.select().from(aiCallsMonthly);
    expect(monthly).toHaveLength(1);
    expect(monthly[0].promptTokens).toBe(N * 10);
    expect(monthly[0].completionTokens).toBe(N * 5);
    // What each call was charged, summed: not a fresh price for the summed tokens.
    expect(monthly[0].costCents).toBe(N);
  });
});

describe("aggregateAiCalls", () => {
  const row = (over: Partial<AiCallRow>): AiCallRow => ({
    id: "c1",
    accountId: "acc_1",
    model: "claude-sonnet-5",
    promptTokens: 1000,
    completionTokens: 500,
    costCents: 1,
    createdAt: new Date("2026-04-10T00:00:00.000Z"),
    ...over,
  });

  it("splits by month, model, and account; null account collapses to empty key", () => {
    const out = retention.aggregateAiCalls([
      row({ id: "a", createdAt: new Date("2026-04-10T00:00:00.000Z") }),
      row({ id: "b", createdAt: new Date("2026-05-10T00:00:00.000Z") }),
      row({ id: "c", model: "claude-haiku-4-5-20251001" }),
      row({ id: "d", accountId: null }),
    ]);
    expect(out).toHaveLength(4);
    expect(out.some((g) => g.accountKey === "")).toBe(true);
  });
});
