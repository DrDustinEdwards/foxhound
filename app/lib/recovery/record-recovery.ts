import { likeStartsWith } from "@dustinedwards/site-runtime/d1";
import { errorMessage } from "@dustinedwards/site-runtime/log";
import { type AnyColumn, and, eq, gte, isNull, ne, sql } from "drizzle-orm";

import type { Db, MoneyWriteBatch } from "~/db";
import { failedPayments, getDb, outcomes, recoveredPayments, recoverySteps } from "~/db";
import { DAY_MS } from "~/lib/constants";
import { executeMoneyWrite } from "~/lib/money/execute";

import { isBillableAttribution, type ResolvedAttribution } from "./attribution";

// One atomic money-write batch: the recovered_payments row (the billing denominator) and its outcomes row. The
// retry executor never inserts here; it only reconciles with an UPDATE.

/** Off the paying charge's balance transaction, in its own currency. Display only, never billed on. */
export interface RecoveredChargeFee {
  stripeBalanceTransactionId: string;
  stripeFeeCents: number;
  netAmountCents: number;
  netCurrency: string;
}

export interface RecordRecoveryInput {
  accountId: string;
  failedPaymentId: string;
  amountCents: number;
  currency: string;
  recoveredAt: Date;
  attribution: ResolvedAttribution;
  /** E.g. the succeeded retry. */
  recoveredByStepId?: string | null;
  /** retry | email | card_update | stripe_baseline. */
  recoveryMethod: string;
  /** Stable per recovery event (e.g. the Stripe event id), so replays collapse. */
  idempotencyKey: string;
  /** Best effort. */
  chargeFee?: RecoveredChargeFee | null;
}

export function buildRecoveryBatch(db: Db, input: RecordRecoveryInput): MoneyWriteBatch {
  const attributed = isBillableAttribution(input.attribution.kind);
  const key = `recovery:${input.idempotencyKey}`;
  // Born REFUNDED or DISPUTED when intake already stamped the failed payment. A subquery inside the INSERT, so no
  // window opens between deciding and writing.
  const fromMarker = (column: AnyColumn) =>
    sql`(select ${column} from ${failedPayments} where ${failedPayments.id} = ${input.failedPaymentId})`;
  // THE GUARD IS JOINED TO THE WRITE. If the status flip matched nothing (recovery canceled a moment earlier), this
  // is NULL, the NOT NULL account_id refuses the insert and the batch rolls back: no billable row.
  const accountIdIfFlipped = sql`(${db
    .select({ accountId: failedPayments.accountId })
    .from(failedPayments)
    .where(
      and(
        eq(failedPayments.id, input.failedPaymentId),
        eq(failedPayments.accountId, input.accountId),
        eq(failedPayments.status, "recovered"),
        eq(failedPayments.resolvedAt, input.recoveredAt),
      ),
    )})`;
  // Outcomes goes FIRST: its key makes a second recorder read as a replay before the guarded insert can refuse.
  return [
    db.insert(outcomes).values({
      accountId: input.accountId,
      product: "recovery",
      eventType: "payment_recovered",
      outcome: attributed ? "recovered_attributed" : "recovered_baseline",
      outcomeAt: input.recoveredAt,
      createdAt: input.recoveredAt,
      idempotencyKey: key,
      attributionKind: input.attribution.kind,
      attributedRef: input.attribution.ref,
      eventData: {
        amountCents: input.amountCents,
        currency: input.currency,
        method: input.recoveryMethod,
      },
    }),
    db.insert(recoveredPayments).values({
      accountId: accountIdIfFlipped,
      failedPaymentId: input.failedPaymentId,
      recoveredAt: input.recoveredAt,
      amountCents: input.amountCents,
      currency: input.currency,
      recoveryMethod: input.recoveryMethod,
      recoveredByStepId: input.recoveredByStepId ?? null,
      attributionKind: input.attribution.kind,
      attributionRef: input.attribution.ref,
      // Baseline stays null (free).
      attributedAt: attributed ? input.recoveredAt : null,
      refundedAt: fromMarker(failedPayments.refundSignalAt),
      refundedCents: sql`coalesce(${fromMarker(failedPayments.refundSignalCents)}, 0)`,
      disputedAt: fromMarker(failedPayments.disputeSignalAt),
      stripeBalanceTransactionId: input.chargeFee?.stripeBalanceTransactionId ?? null,
      stripeFeeCents: input.chargeFee?.stripeFeeCents ?? null,
      netAmountCents: input.chargeFee?.netAmountCents ?? null,
      netCurrency: input.chargeFee?.netCurrency ?? null,
    }),
  ];
}

export interface RetryReconciliationInput {
  accountId: string;
  failedPaymentId: string;
  /** The cause of the recovery. */
  stepId: string;
  recoveredAt: Date;
  /** Upgrade only a row at this attribution; absent, any not already foxhound_retry. */
  fromKind?: "stripe_baseline";
}

/**
 * For the reverse race: the webhook (the sole inserter) recorded the payment before the retry's step landed, so it
 * fell back to a lesser attribution. UPDATE only, so it cannot collide with that insert.
 */
function buildRetryReconciliationBatch(db: Db, input: RetryReconciliationInput): MoneyWriteBatch {
  const key = `recovery:${input.failedPaymentId}`;
  return [
    db
      .update(recoveredPayments)
      .set({
        attributionKind: "foxhound_retry",
        attributionRef: input.stepId,
        recoveredByStepId: input.stepId,
        recoveryMethod: "foxhound_retry",
        attributedAt: input.recoveredAt,
      })
      .where(
        and(
          eq(recoveredPayments.failedPaymentId, input.failedPaymentId),
          eq(recoveredPayments.accountId, input.accountId),
          input.fromKind
            ? eq(recoveredPayments.attributionKind, input.fromKind)
            : ne(recoveredPayments.attributionKind, "foxhound_retry"),
        ),
      ),
    db
      .update(outcomes)
      .set({
        outcome: "recovered_attributed",
        attributionKind: "foxhound_retry",
        attributedRef: input.stepId,
      })
      .where(
        and(
          eq(outcomes.idempotencyKey, key),
          eq(outcomes.accountId, input.accountId),
          ne(outcomes.attributionKind, "foxhound_retry"),
        ),
      ),
  ];
}

/** The first statement (the recovered_payments UPDATE) changed a row. */
function upgradedARow(result: { applied: boolean; changes?: number[] }): boolean {
  return result.applied && (result.changes?.[0] ?? 0) > 0;
}

// The webhook's write may not have landed yet.
const RECONCILE_RETRY_DELAYS_MS = [0, 150, 350];

/** True only when an attempt upgraded a row; a later webhook is caught by upgradeMissedRetryAttributions. */
export async function reconcileRetryRecovery(
  env: Env,
  input: RetryReconciliationInput,
): Promise<boolean> {
  for (let attempt = 0; attempt < RECONCILE_RETRY_DELAYS_MS.length; attempt++) {
    const delayMs = RECONCILE_RETRY_DELAYS_MS[attempt];
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    const result = await executeMoneyWrite(env, {
      accountId: input.accountId,
      idempotencyKey: `recovery-reconcile:${input.failedPaymentId}:${attempt}`,
      build: (db) => buildRetryReconciliationBatch(db, input),
    });
    if (upgradedARow(result)) return true;
  }
  return false;
}

/** A week covers every missed daily sweep without re-attributing (and so newly billing) old history. */
const ATTRIBUTION_SWEEP_LOOKBACK_MS = 7 * DAY_MS;
const ATTRIBUTION_SWEEP_LIMIT = 200;

export interface AttributionSweepResult {
  upgraded: number;
  failed: { failedPaymentId: string; error: string }[];
}

/** Backstop for reconcileRetryRecovery. UPDATE only, so a rerun is a no-op. */
export async function upgradeMissedRetryAttributions(
  env: Env,
  now: Date,
): Promise<AttributionSweepResult> {
  const db = getDb(env);
  const rows = await db
    .select({
      accountId: recoveredPayments.accountId,
      failedPaymentId: recoveredPayments.failedPaymentId,
      recoveredAt: recoveredPayments.recoveredAt,
      stepId: recoverySteps.id,
    })
    .from(recoveredPayments)
    .innerJoin(
      recoverySteps,
      and(
        eq(recoverySteps.failedPaymentId, recoveredPayments.failedPaymentId),
        eq(recoverySteps.accountId, recoveredPayments.accountId),
      ),
    )
    .where(
      and(
        eq(recoveredPayments.attributionKind, "stripe_baseline"),
        isNull(recoveredPayments.deletedAt),
        gte(recoveredPayments.recoveredAt, new Date(now.getTime() - ATTRIBUTION_SWEEP_LOOKBACK_MS)),
        likeStartsWith(recoverySteps.stepType, "retry_"),
        eq(recoverySteps.result, "retry_succeeded"),
        isNull(recoverySteps.deletedAt),
      ),
    )
    .limit(ATTRIBUTION_SWEEP_LIMIT);

  const result: AttributionSweepResult = { upgraded: 0, failed: [] };
  const done = new Set<string>();
  for (const row of rows) {
    if (done.has(row.failedPaymentId)) continue;
    done.add(row.failedPaymentId);
    try {
      const write = await executeMoneyWrite(env, {
        accountId: row.accountId,
        idempotencyKey: `recovery-reconcile-sweep:${row.failedPaymentId}:${row.stepId}`,
        build: (bdb) =>
          buildRetryReconciliationBatch(bdb, {
            accountId: row.accountId,
            failedPaymentId: row.failedPaymentId,
            stepId: row.stepId,
            recoveredAt: row.recoveredAt,
            fromKind: "stripe_baseline",
          }),
      });
      if (upgradedARow(write)) result.upgraded += 1;
    } catch (err) {
      result.failed.push({
        failedPaymentId: row.failedPaymentId,
        error: errorMessage(err),
      });
    }
  }
  return result;
}
