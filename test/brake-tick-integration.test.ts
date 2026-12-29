import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection, addFailedPayment } from "./helpers/seed";

// Drives the real composed selection guard against a migrated in-memory schema: a brake-paused account's due steps are not selected.

const ACCOUNT_ID = "acct_1";
const T0 = new Date("2026-07-26T00:00:00.000Z");

const harness = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { checkTickGuards } = await import("~/lib/cron/tick-guards");
const { engageBrake } = await import("~/lib/admin/brake.server");
const { triggerDepsFor } = await import("~/lib/recovery/manual-action-deps.server");
const { RECOVERY_TICK_CRON_NAME } = await import("~/lib/constants");
const schema = await import("~/db/schema");

const ACTOR = "admin@foxhoundapp.com";

async function seed() {
  const { db, sqlite } = createInMemoryDb();
  harness.db = db;
  addAccount(sqlite);
  addConnection(sqlite);
  addFailedPayment(sqlite, { stripeConnectionId: "conn_acct_1" });
  await db.insert(schema.recoverySteps).values({
    id: "step_1",
    accountId: ACCOUNT_ID,
    failedPaymentId: "fp_1",
    stepType: "retry_early",
    stepNumber: 1,
    scheduledAt: T0,
  });
  return db;
}

beforeEach(() => {
  harness.db = null;
});

describe("the real mid-run guard reads live state", () => {
  it("reports the account ineligible the moment the brake marks it", async () => {
    const db = await seed();

    expect(await checkTickGuards({} as Env, ACCOUNT_ID)).toEqual({
      tickEnabled: true,
      accountEligible: true,
    });

    await engageBrake(db, { actorEmail: ACTOR });

    expect(await checkTickGuards({} as Env, ACCOUNT_ID)).toEqual({
      tickEnabled: true,
      accountEligible: false,
    });
  });

  it("reports the tick disabled from cron_config, and treats a missing row as enabled", async () => {
    const db = await seed();

    // A missing row means enabled.
    expect((await checkTickGuards({} as Env, ACCOUNT_ID)).tickEnabled).toBe(true);

    await db
      .insert(schema.cronConfig)
      .values({ cronName: RECOVERY_TICK_CRON_NAME, enabled: false, updatedAt: T0 });

    expect((await checkTickGuards({} as Env, ACCOUNT_ID)).tickEnabled).toBe(false);
  });

  it("the stopped loop stops a merchant's own Trigger press too", async () => {
    const db = await seed();
    const { loadStep } = triggerDepsFor({} as Env, db);
    expect((await loadStep(ACCOUNT_ID, "step_1"))?.stepId).toBe("step_1");

    await db
      .insert(schema.cronConfig)
      .values({ cronName: RECOVERY_TICK_CRON_NAME, enabled: false, updatedAt: T0 });
    expect(await loadStep(ACCOUNT_ID, "step_1")).toBeNull();
  });
});

describe("the tick guard fails closed in both halves", () => {
  it("throws rather than reading a malformed batch result as enabled", async () => {
    await seed();
    const realBatch = (harness.db as { batch: (s: unknown[]) => Promise<unknown> }).batch;
    (harness.db as { batch: unknown }).batch = async () => [{ notAnArray: true }, []];
    await expect(checkTickGuards({} as Env, ACCOUNT_ID)).rejects.toThrow(/unexpected batch result/);
    (harness.db as { batch: unknown }).batch = realBatch;
  });

  it("throws when a present cron_config row carries a non-boolean enabled", async () => {
    await seed();
    const realBatch = (harness.db as { batch: (s: unknown[]) => Promise<unknown> }).batch;
    (harness.db as { batch: unknown }).batch = async () => [[{ enabled: "yes" }], []];
    await expect(checkTickGuards({} as Env, ACCOUNT_ID)).rejects.toThrow(/not a boolean/);
    (harness.db as { batch: unknown }).batch = realBatch;
  });
});
