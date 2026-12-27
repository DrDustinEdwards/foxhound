import { and, eq, gt, inArray, lt, or, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import { type Db, failedPayments, recoverySteps } from "~/db";
import {
  DAY_MS,
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_UNRECOVERED,
  FAILED_PAYMENT_STATUS_WAITING,
  HOUR_MS,
  LATE_START_DAYS,
  ONE_TIME_MAX_AGE_DAYS,
  RECOVERY_MAX_AGE_DAYS,
  STEP_TIMING_EMAIL_DAY3_HOURS,
} from "~/lib/constants";
import {
  buildSequenceRestart,
  neverStartedCondition,
  stepPendingCondition,
} from "~/lib/cron/due-steps";
import { ONE_TIME_KINDS } from "~/lib/recovery/payment-kind";
import { SKIPPED_TOO_OLD } from "~/lib/recovery/step-state";

// RECOVERY'S FIRST START. Until the switch is first turned on, a failed payment's planned steps wait where they are
// (cron/due-steps.ts neverStartedCondition). These statements run in the same batch as the switch, before it.

/**
 * What turning recovery on for the first time does to the payments that waited for it. Each statement does nothing on
 * an account whose recovery was ever on.
 *   1. A payment that failed too long ago is recorded as not started.
 *   2. One that failed over a week ago loses the steps past its age limit, as a late intake does (planRecoverySteps).
 *   3. Every sequence whose first step is late starts from it now, its days between steps unchanged.
 */
export function buildFirstStart(
  db: Db,
  accountId: string,
  now: Date,
): [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]] {
  const failedOver = (days: number) =>
    lt(failedPayments.detectedAt, new Date(now.getTime() - days * DAY_MS));
  const held = and(
    eq(failedPayments.accountId, accountId),
    inArray(failedPayments.status, [FAILED_PAYMENT_STATUS_ACTIVE, FAILED_PAYMENT_STATUS_WAITING]),
    neverStartedCondition(),
  )!;
  const tooOld = and(
    held,
    or(
      failedOver(RECOVERY_MAX_AGE_DAYS),
      and(inArray(failedPayments.kind, ONE_TIME_KINDS), failedOver(ONE_TIME_MAX_AGE_DAYS)),
    ),
  );
  // The sequence's first pending step is never one of those removed, so this holds still while they go.
  const offset = sql`${recoverySteps.scheduledAt} - (
    select min(planned.scheduled_at) from ${recoverySteps} as planned
    where planned.failed_payment_id = ${recoverySteps.failedPaymentId}
    and planned.executed_at is null and planned.result is null and planned.deleted_at is null
  )`;
  const failedAt = sql`(
    select late.detected_at from ${failedPayments} as late where late.id = ${recoverySteps.failedPaymentId}
  )`;
  return [
    db
      .update(recoverySteps)
      .set({ result: SKIPPED_TOO_OLD })
      .where(
        and(
          stepPendingCondition(),
          inArray(
            recoverySteps.failedPaymentId,
            db.select({ id: failedPayments.id }).from(failedPayments).where(tooOld),
          ),
        ),
      ),
    db
      .update(failedPayments)
      .set({ status: FAILED_PAYMENT_STATUS_UNRECOVERED, resolvedAt: now })
      .where(tooOld),
    db.delete(recoverySteps).where(
      and(
        stepPendingCondition(),
        inArray(
          recoverySteps.failedPaymentId,
          db
            .select({ id: failedPayments.id })
            .from(failedPayments)
            .where(and(held, failedOver(LATE_START_DAYS))),
        ),
        gt(offset, STEP_TIMING_EMAIL_DAY3_HOURS * HOUR_MS),
        gt(sql`${now.getTime()} + ${offset} - ${failedAt}`, RECOVERY_MAX_AGE_DAYS * DAY_MS),
      ),
    ),
    buildSequenceRestart(db, held, now),
  ];
}
