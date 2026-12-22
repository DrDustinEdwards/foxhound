import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import type { RecoveryTickDeps } from "~/lib/cron/recovery-tick";

// A lost or open dispute stops card retries: never charged, the step goes terminal, the suppression is recorded.

const T0 = new Date("2026-07-26T00:00:00.000Z");

const harness = vi.hoisted(() => ({ db: null as unknown, outcomes: [] as unknown[] }));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/engine/outcomes", () => ({
  recordOutcome: async (_env: unknown, params: unknown) => {
    harness.outcomes.push(params);
    return true;
  },
}));

const { runRecoveryTick } = await import("~/lib/cron/recovery-tick");
const schema = await import("~/db/schema");

async function seed(disputeState: string) {
  const { db } = createInMemoryDb();
  harness.db = db;
  await db
    .insert(schema.accounts)
    .values({ id: "acc_1", name: "Live Co", createdAt: T0, liveSendsEnabled: true });
  await db.insert(schema.stripeConnections).values({
    id: "conn_1",
    accountId: "acc_1",
    stripeUserId: "acct_1",
    stripeAccessToken: "iv:cipher",
    isPrimary: true,
    createdAt: T0,
  });
  await db.insert(schema.failedPayments).values({
    id: "fp_1",
    accountId: "acc_1",
    stripeConnectionId: "conn_1",
    stripeEventId: "evt_1",
    stripeInvoiceId: "in_1",
    stripeCustomerId: "cus_1",
    customerEmail: "payer@example.com",
    amountCents: 10_000,
    currency: "usd",
    declineCategory: "soft",
    status: "active",
    detectedAt: T0,
  });
  await db.insert(schema.recoverySteps).values({
    id: "step_1",
    accountId: "acc_1",
    failedPaymentId: "fp_1",
    stepType: "retry_early",
    stepNumber: 1,
    scheduledAt: T0,
  });
  await db.insert(schema.disputes).values({
    id: "dp_1",
    accountId: "acc_1",
    stripeDisputeId: "dp_stripe_1",
    stripeChargeId: "ch_1",
    stripeCustomerId: "cus_1",
    amountCents: 10_000,
    currency: "usd",
    reason: "fraudulent",
    status: "lost",
    state: disputeState,
    createdAt: T0,
  });
  return db;
}

const deps = (runRetry: RecoveryTickDeps["runRetry"]) => ({
  runRetry,
  checkGuards: async () => ({ tickEnabled: true, accountEligible: true }),
  flipExhausted: async () => [],
});

beforeEach(() => {
  harness.outcomes = [];
});

describe("a lost or open dispute stops card retries", () => {
  it.each([
    ["resolved_lost", "retry_skipped_dispute_lost"],
    ["pending_review", "retry_skipped_dispute_open"],
    ["submitted", "retry_skipped_dispute_open"],
  ])("%s: skips the charge, stamps the step and records why", async (state, result) => {
    const db = await seed(state);
    const runRetry = vi.fn(async () => ({ recovered: false }));

    await runRecoveryTick({} as Env, deps(runRetry));

    expect(runRetry).not.toHaveBeenCalled();
    const [step] = await db
      .select()
      .from(schema.recoverySteps)
      .where(eq(schema.recoverySteps.id, "step_1"));
    expect(step.result).toBe(result);
    expect(step.executedAt).not.toBeNull();
    expect(harness.outcomes).toEqual([
      expect.objectContaining({
        accountId: "acc_1",
        eventType: "recovery_retry_suppressed",
        outcome: "suppressed",
        idempotencyKey: "recovery_retry_suppressed_step_1",
      }),
    ]);
  });

  it.each(["resolved_won", "inquiry_closed"])("%s: still charges", async (state) => {
    await seed(state);
    const runRetry = vi.fn(async () => ({ recovered: false }));

    await runRecoveryTick({} as Env, deps(runRetry));

    expect(runRetry).toHaveBeenCalledTimes(1);
    expect(harness.outcomes).toEqual([]);
  });
});
