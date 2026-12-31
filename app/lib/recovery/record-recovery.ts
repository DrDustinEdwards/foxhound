import { likeStartsWith } from "@dustinedwards/site-runtime/d1";
import { errorMessage } from "@dustinedwards/site-runtime/log";
import {
  type AnyColumn,
  and,
  asc,
  eq,
  exists,
  gte,
  inArray,
  isNull,
  notExists,
  or,
  sql,
} from "drizzle-orm";

import type { Db, MoneyWriteBatch } from "~/db";
import {
  billingLineItems,
  failedPayments,
  getDb,
  outcomes,
  recoveredPayments,
  recoverySteps,
} from "~/db";
import { type AttributionKind, DAY_MS, type MANUAL_ATTRIBUTION_KIND } from "~/lib/constants";
import { executeMoneyWrite } from "~/lib/money/execute";

import { isBillableAttribution, recoveryMethodOf, type ResolvedAttribution } from "./attribution";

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
  // is NULL, the NOT NULL account_id refuses the insert and the batch rolls back: no billable row. The same when the
  // click it bills on was marked suspect since it was read; the redelivery attributes it again.
  const { ref, clickedAt } = input.attribution;
  const clickStillClean =
    ref && clickedAt
      ? exists(
          db
            .select({ id: recoverySteps.id })
            .from(recoverySteps)
            .where(
              and(
                eq(recoverySteps.id, ref),
                or(
                  eq(recoverySteps.lastCleanClickAt, clickedAt),
                  and(
                    eq(recoverySteps.clickedAt, clickedAt),
                    isNull(recoverySteps.clickSuspectReason),
                  ),
                ),
              ),
            ),
        )
      : undefined;
  const accountIdIfFlipped = sql`(${db
    .select({ accountId: failedPayments.accountId })
    .from(failedPayments)
    .where(
      and(
        eq(failedPayments.id, input.failedPaymentId),
        eq(failedPayments.accountId, input.accountId),
        eq(failedPayments.status, "recovered"),
        eq(failedPayments.resolvedAt, input.recoveredAt),
        clickStillClean,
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

interface ReattributionInput {
  accountId: string;
  failedPaymentId: string;
  recoveredAt: Date;
  attribution: ResolvedAttribution;
  /** Change only a row at one of these. Never `manual`: the merchant's own word is not billed on. */
  fromKinds: Exclude<AttributionKind, typeof MANUAL_ATTRIBUTION_KIND>[];
  /** Leave a recovery already on an invoice as it was billed. */
  unbilledOnly?: boolean;
}

/**
 * Moves a recorded recovery to another attribution: a retry that landed after the webhook (the sole inserter) recorded
 * the payment, or an email click found suspect afterwards. UPDATE only, so it cannot collide with that insert.
 */
export function buildReattributionBatch(db: Db, input: ReattributionInput): MoneyWriteBatch {
  const { accountId, failedPaymentId, attribution, fromKinds } = input;
  const attributed = isBillableAttribution(attribution.kind);
  const unbilled = input.unbilledOnly
    ? notExists(
        db
          .select({ id: billingLineItems.id })
          .from(billingLineItems)
          .where(
            sql`${billingLineItems.recoveredPaymentId} in (select "id" from ${recoveredPayments} where "failed_payment_id" = ${failedPaymentId})`,
          ),
      )
    : undefined;
  return [
    db
      .update(recoveredPayments)
      .set({
        attributionKind: attribution.kind,
        attributionRef: attribution.ref,
        recoveredByStepId: attribution.ref,
        recoveryMethod: recoveryMethodOf(attribution.kind),
        attributedAt: attributed ? input.recoveredAt : null,
      })
      .where(
        and(
          eq(recoveredPayments.failedPaymentId, failedPaymentId),
          eq(recoveredPayments.accountId, accountId),
          inArray(recoveredPayments.attributionKind, fromKinds),
          unbilled,
        ),
      ),
    db
      .update(outcomes)
      .set({
        outcome: attributed ? "recovered_attributed" : "recovered_baseline",
        attributionKind: attribution.kind,
        attributedRef: attribution.ref,
      })
      .where(
        and(
          eq(outcomes.idempotencyKey, `recovery:${failedPaymentId}`),
          eq(outcomes.accountId, accountId),
          inArray(outcomes.attributionKind, fromKinds),
          unbilled,
        ),
      ),
  ];
}

export interface RetryReconciliationInput extends Pick<
  ReattributionInput,
  "accountId" | "failedPaymentId" | "recoveredAt"
> {
  /** The retry that caused the recovery. */
  stepId: string;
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
  const { stepId, ...recovery } = input;
  for (let attempt = 0; attempt < RECONCILE_RETRY_DELAYS_MS.length; attempt++) {
    const delayMs = RECONCILE_RETRY_DELAYS_MS[attempt];
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    const result = await executeMoneyWrite(env, {
      accountId: input.accountId,
      idempotencyKey: `recovery-reconcile:${input.failedPaymentId}:${attempt}`,
      build: (db) =>
        buildReattributionBatch(db, {
          ...recovery,
          attribution: { kind: "foxhound_retry", ref: stepId },
          fromKinds: ["stripe_baseline", "email_engaged", "card_update"],
        }),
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
      stepId: sql<string>`min(${recoverySteps.id})`,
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
    .groupBy(recoveredPayments.id)
    .orderBy(asc(recoveredPayments.recoveredAt))
    .limit(ATTRIBUTION_SWEEP_LIMIT);

  const result: AttributionSweepResult = { upgraded: 0, failed: [] };
  for (const row of rows) {
    try {
      const write = await executeMoneyWrite(env, {
        accountId: row.accountId,
        idempotencyKey: `recovery-reconcile-sweep:${row.failedPaymentId}:${row.stepId}`,
        build: (bdb) =>
          buildReattributionBatch(bdb, {
            accountId: row.accountId,
            failedPaymentId: row.failedPaymentId,
            attribution: { kind: "foxhound_retry", ref: row.stepId },
            recoveredAt: row.recoveredAt,
            fromKinds: ["stripe_baseline"],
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
