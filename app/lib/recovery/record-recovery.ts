import { likeStartsWith } from "@dustinedwards/site-runtime/d1";
import { errorMessage } from "@dustinedwards/site-runtime/log";
import { type AnyColumn, and, eq, gte, isNull, ne, sql } from "drizzle-orm";

import type { Db, MoneyWriteBatch } from "~/db";
import { failedPayments, getDb, outcomes, recoveredPayments, recoverySteps } from "~/db";
import { DAY_MS } from "~/lib/constants";
import { executeMoneyWrite } from "~/lib/money/execute";

import { isBillableAttribution, type ResolvedAttribution } from "./attribution";

// Records a recovered payment with its attribution, through the per-account money-write Durable Object, as one
// atomic batch: the recovered_payments row (the billing denominator) and its outcomes row. The retry executor
// (retry-step.ts) never inserts here; it only calls reconcileRetryRecovery, an UPDATE-only correction for the
// window where the webhook records the recovery before the retry's step lands.

/** What Stripe took from a recovered payment, off the paying charge's balance
 *  transaction (webhooks/connected-reads.ts resolveRecoveredChargeFee). `netCurrency`
 *  is the balance transaction's own currency. Display only, never billed on. */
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
  /** The recovery_steps row credited (e.g. the succeeded retry), if any. */
  recoveredByStepId?: string | null;
  /** How the money came back: retry | email | card_update | stripe_baseline. */
  recoveryMethod: string;
  /** Stable per recovery event (e.g. the Stripe event id) so replays collapse. */
  idempotencyKey: string;
  /** Read before the batch, best effort; null leaves the fee columns null. */
  chargeFee?: RecoveredChargeFee | null;
}

/** The atomic batch for a recovery recording. Extracted so it is unit-testable. */
export function buildRecoveryBatch(db: Db, input: RecordRecoveryInput): MoneyWriteBatch {
  const attributed = isBillableAttribution(input.attribution.kind);
  const key = `recovery:${input.idempotencyKey}`;
  // A recovery is born REFUNDED (and with the refunded amount so far) or DISPUTED when charge.refunded or dispute
  // intake already stamped the failed payment (buildDisputedAtStamp). Read as a correlated subquery inside the INSERT,
  // so no window opens between deciding and writing.
  const fromMarker = (column: AnyColumn) =>
    sql`(select ${column} from ${failedPayments} where ${failedPayments.id} = ${input.failedPaymentId})`;
  // THE GUARD IS JOINED TO THE WRITE. If the status flip matched nothing (the merchant canceled recovery a moment
  // earlier), this subquery is NULL, the NOT NULL account_id refuses the insert and the whole batch rolls back, so no
  // billable row is written against a payment that is not recovered.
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
  // The outcomes row goes FIRST: its key is the exactly-once backstop, so a second recorder reads as a replay (applied=false) before the guarded insert can refuse.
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
      // Attributed recoveries stamp attributed_at; baseline stays null (free).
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
  /** The succeeded retry step, the ground-truth cause of the recovery. */
  stepId: string;
  recoveredAt: Date;
  /** Upgrade only a row at exactly this attribution (the daily sweep passes
   *  stripe_baseline). Absent: any row not already foxhound_retry. */
  fromKind?: "stripe_baseline";
}

/**
 * The UPDATE-only correction for the reverse race: the invoice.payment_succeeded webhook (the sole inserter) recorded
 * the payment before this retry's step patch landed, so it fell back to a lesser attribution (usually
 * stripe_baseline). It never inserts, so it cannot collide with the webhook's insert.
 */
export function buildRetryReconciliationBatch(
  db: Db,
  input: RetryReconciliationInput,
): MoneyWriteBatch {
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

/** True only when the batch's first statement (the recovered_payments UPDATE) changed a row. */
function upgradedARow(result: { applied: boolean; changes?: number[] }): boolean {
  return result.applied && (result.changes?.[0] ?? 0) > 0;
}

// A single reconcile attempt cannot see a webhook write that has not landed in the DB yet.
const RECONCILE_RETRY_DELAYS_MS = [0, 150, 350];

/** Reconcile a landed retry against what the webhook already recorded, through the money-write DO. True only when an attempt upgraded a row; a later webhook is caught by upgradeMissedRetryAttributions. */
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

/** The backstop for reconcileRetryRecovery: a stripe_baseline recovery whose payment has a succeeded retry step is upgraded to foxhound_retry by the same UPDATE-only batch, so a rerun is a no-op. */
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
