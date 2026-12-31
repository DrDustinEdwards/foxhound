import { afterEach, describe, expect, it, vi } from "vitest";

import * as schema from "~/db/schema";
import {
  reconcileRetryRecovery,
  upgradeMissedRetryAttributions,
} from "~/lib/recovery/record-recovery";
import type { ResolvedAttribution } from "~/lib/recovery/attribution";
import { buildRecoverBatch } from "~/lib/webhooks/batches";

import { addAccount, addFailedPayment } from "./helpers/seed";
import { createInMemoryDb, inMemoryMoneyWriter, runStatement } from "./helpers/inmemory-db";

const realDb = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/db")>();
  return {
    ...actual,
    getDb: (env: Env) => (realDb.db as ReturnType<typeof actual.getDb>) ?? actual.getDb(env),
  };
});

// The webhook is the sole recovery recorder; the retry executor only reconciles attribution.
// Driven through the real money committer on the migrated schema.

const now = new Date("2026-07-20T00:00:00.000Z");
const STEP = { accountId: "acc_1", failedPaymentId: "fp_1", stepId: "step_1", recoveredAt: now };

afterEach(() => {
  realDb.db = null;
  vi.useRealTimers();
});

function seed() {
  const { sqlite, db } = createInMemoryDb();
  realDb.db = db;
  addAccount(sqlite, { id: "acc_1" });
  addFailedPayment(sqlite, {
    accountId: "acc_1",
    stripeEventId: "evt_intake",
    amountCents: 4200,
    detectedAt: new Date(now.getTime() - 60_000),
  });
  runStatement(
    sqlite,
    db.insert(schema.recoverySteps).values({
      id: "step_1",
      accountId: "acc_1",
      failedPaymentId: "fp_1",
      stepType: "retry_1",
      scheduledAt: now,
      executedAt: now,
      result: "retry_succeeded",
    }),
  );
  const writer = inMemoryMoneyWriter(() => sqlite);
  const env = { MONEY_WRITER: writer.binding } as unknown as Env;

  /** The webhook's recovery batch, committed as the money writer does. */
  const recoverViaWebhook = (
    eventId: string,
    attribution: ResolvedAttribution,
    idempotencyKey = `webhook:${eventId}`,
  ) =>
    writer.binding.get("acc_1").commit({
      idempotencyKey,
      statements: buildRecoverBatch(db, {
        claim: {
          stripeEventId: eventId,
          eventType: "invoice.payment_succeeded",
          accountId: "acc_1",
          receivedAt: now,
          payload: {},
        },
        accountId: "acc_1",
        failedPaymentId: "fp_1",
        amountPaidCents: 4200,
        currency: "usd",
        recoveredAt: now,
        attribution,
        recoveredByStepId: attribution.ref,
        recoveryMethod: attribution.kind,
        idempotencyKey: "fp_1",
      }).map((s) => (s as unknown as { toSQL(): { sql: string; params: unknown[] } }).toSQL()),
    });

  const state = async () => {
    const [payment] = await db.select().from(schema.failedPayments);
    const [recovery] = await db.select().from(schema.recoveredPayments);
    const [outcome] = await db.select().from(schema.outcomes);
    return {
      status: payment.status,
      attribution: recovery?.attributionKind,
      outcomeAttribution: outcome?.attributionKind,
    };
  };
  return { db, env, recoverViaWebhook, state };
}

describe("recovery collapse: reverse race (webhook records before the executor's patch lands)", () => {
  it("the webhook's early baseline record does not block the status flip, and the later reconcile upgrades it once", async () => {
    const { env, recoverViaWebhook, state } = seed();

    const webhook = await recoverViaWebhook("evt_1", { kind: "stripe_baseline", ref: null });
    expect(webhook.applied).toBe(true);
    expect(await state()).toEqual({
      status: "recovered",
      attribution: "stripe_baseline",
      outcomeAttribution: "stripe_baseline",
    });

    expect(await reconcileRetryRecovery(env, STEP)).toBe(true);
    expect(await state()).toEqual({
      status: "recovered",
      attribution: "foxhound_retry",
      outcomeAttribution: "foxhound_retry",
    });

    vi.useFakeTimers();
    const again = reconcileRetryRecovery(env, STEP);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await again).toBe(false);
    expect((await state()).attribution).toBe("foxhound_retry");
  });

  it("a redelivered webhook event does not re-run or disturb the already-landed recovery", async () => {
    const { recoverViaWebhook, state } = seed();
    const retry: ResolvedAttribution = { kind: "foxhound_retry", ref: "step_1" };
    await recoverViaWebhook("evt_1", retry);

    // A different commit key reaches the batch again; the webhook_events unique index rejects it whole.
    const replay = await recoverViaWebhook("evt_1", retry, "webhook:evt_1:replay");
    expect(replay.applied).toBe(false);
    expect(await state()).toEqual({
      status: "recovered",
      attribution: "foxhound_retry",
      outcomeAttribution: "foxhound_retry",
    });
  });
});

describe("recovery collapse: a payment the merchant marked recovered", () => {
  it("is never turned into a billable retry", async () => {
    const { env, recoverViaWebhook, state } = seed();
    await recoverViaWebhook("evt_1", { kind: "manual", ref: null });
    vi.useFakeTimers();
    const reconcile = reconcileRetryRecovery(env, STEP);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await reconcile).toBe(false);
    expect(await state()).toEqual({
      status: "recovered",
      attribution: "manual",
      outcomeAttribution: "manual",
    });
  });
});

describe("recovery collapse: reconcileRetryRecovery's retry window", () => {
  it("catches a webhook baseline write that lands in the gap between retry attempts", async () => {
    const { env, recoverViaWebhook, state } = seed();
    vi.useFakeTimers();

    const reconcile = reconcileRetryRecovery(env, STEP);
    await vi.advanceTimersByTimeAsync(0);
    expect((await state()).attribution).toBeUndefined();

    await recoverViaWebhook("evt_1", { kind: "stripe_baseline", ref: null });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await reconcile).toBe(true);

    expect(await state()).toEqual({
      status: "recovered",
      attribution: "foxhound_retry",
      outcomeAttribution: "foxhound_retry",
    });
  });

  it("reports false when no recovery row exists yet, and the daily sweep later upgrades the late baseline once", async () => {
    const { db, env, recoverViaWebhook } = seed();
    vi.useFakeTimers();
    const reconcile = reconcileRetryRecovery(env, STEP);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await reconcile).toBe(false);
    vi.useRealTimers();

    await recoverViaWebhook("evt_late", { kind: "stripe_baseline", ref: null });

    const later = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    expect(await upgradeMissedRetryAttributions(env, later)).toEqual({ upgraded: 1, failed: [] });
    expect(await upgradeMissedRetryAttributions(env, later)).toEqual({ upgraded: 0, failed: [] });
    const [row] = await db.select().from(schema.recoveredPayments);
    expect(row.attributionKind).toBe("foxhound_retry");
    expect(row.attributionRef).toBe("step_1");
  });

  it("the sweep's limit counts payments, not their retry steps", async () => {
    const { db, env } = seed();
    const recovered = (failedPaymentId: string, recoveredAt: Date) =>
      db.insert(schema.recoveredPayments).values({
        accountId: "acc_1",
        failedPaymentId,
        recoveredAt,
        amountCents: 4200,
        currency: "usd",
        recoveryMethod: "stripe_baseline",
        attributionKind: "stripe_baseline",
      });
    const retried = (id: string, failedPaymentId: string) =>
      db.insert(schema.recoverySteps).values({
        id,
        accountId: "acc_1",
        failedPaymentId,
        stepType: "retry_1",
        scheduledAt: now,
        executedAt: now,
        result: "retry_succeeded",
      });
    await db.insert(schema.failedPayments).values({
      ...(await db.select().from(schema.failedPayments))[0],
      id: "fp_2",
      stripeEventId: "evt_2",
      stripeInvoiceId: "in_2",
    });
    await recovered("fp_1", now);
    await recovered("fp_2", new Date(now.getTime() + 1000));
    for (let i = 0; i < 200; i++) await retried(`step_more_${i}`, "fp_1");
    await retried("step_z", "fp_2");

    expect(await upgradeMissedRetryAttributions(env, now)).toEqual({ upgraded: 2, failed: [] });
  });
});
