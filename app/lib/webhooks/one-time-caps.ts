import {
  and,
  count,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";

import { type Db, failedPayments, recoverySteps } from "~/db";
import type { MoneyWriteBatch } from "~/db/money-write";
import {
  DAY_MS,
  type DeclineCategory,
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_UNRECOVERED,
  FAILED_PAYMENT_STATUS_WAITING,
  HOUR_MS,
} from "~/lib/constants";
import { buildRecoveryStepInserts } from "~/lib/engine/intake";
import { tookEffectResult } from "~/lib/recovery/dashboard-queries.server";
import { ONE_TIME_KINDS } from "~/lib/recovery/payment-kind";
import { ONE_TIME_FIRST_STEP_HOURS, planRecoverySteps } from "~/lib/recovery/schedule";
import {
  EMAIL_SKIPPED_ACCOUNT_LIMIT,
  EMAIL_SKIPPED_RECIPIENT_LIMIT,
  NOT_STARTED_RESULTS,
} from "~/lib/recovery/step-state";

// How many one-time payment email sequences may start. The recipient of these emails is whatever the payer typed at
// a checkout, so anyone who can reach a merchant's Payment Link can aim them at an address that is not theirs.

/** One-time payments of one recipient being emailed about at a time, per account. */
const ONE_TIME_ACTIVE_PER_RECIPIENT = 1;
/** One-time payment emails one recipient is sent per day, per account, before no new sequence starts for them. */
const ONE_TIME_EMAILS_PER_RECIPIENT_PER_DAY = 2;
/** One-time payment email sequences an account starts per hour. A card-testing run fails hundreds of payments in
 *  minutes; a shop's own customers do not. */
export const ONE_TIME_SEQUENCES_PER_ACCOUNT_PER_HOUR = 30;

interface CapInput {
  accountId: string;
  failedPaymentId: string;
  email: string;
  now: Date;
}

/**
 * `busyStatuses` take the recipient's turn: at intake a waiting payment counts too, so a newer failure queues behind
 * it; when a waiting one starts, only one being emailed does.
 */
function capTests(db: Db, input: CapInput, busyStatuses: string[]) {
  const { accountId, failedPaymentId, now } = input;
  const others = and(
    eq(failedPayments.accountId, accountId),
    ne(failedPayments.id, failedPaymentId),
    inArray(failedPayments.kind, ONE_TIME_KINDS),
  );
  const sameRecipient = eq(
    sql`lower(trim(${failedPayments.customerEmail}))`,
    input.email.trim().toLowerCase(),
  );
  const beingEmailed = db
    .select({ n: count() })
    .from(failedPayments)
    .where(and(others, sameRecipient, inArray(failedPayments.status, busyStatuses)));
  const stepsOfOthers = () =>
    db
      .select({ n: count() })
      .from(recoverySteps)
      .innerJoin(failedPayments, eq(failedPayments.id, recoverySteps.failedPaymentId));
  const sentToday = stepsOfOthers().where(
    and(
      others,
      sameRecipient,
      gte(recoverySteps.executedAt, new Date(now.getTime() - DAY_MS)),
      tookEffectResult(),
    ),
  );
  // Counted from the first step's anchor (takenInAt), not detected_at: a history read takes in failures days old, and
  // they count too.
  const startedThisHour = stepsOfOthers().where(
    and(
      others,
      eq(recoverySteps.stepNumber, 1),
      gte(
        recoverySteps.scheduledAt,
        new Date(now.getTime() - HOUR_MS + ONE_TIME_FIRST_STEP_HOURS * HOUR_MS),
      ),
      or(isNull(recoverySteps.result), notInArray(recoverySteps.result, NOT_STARTED_RESULTS)),
    ),
  );
  return {
    recipientBusy: sql`${beingEmailed} >= ${ONE_TIME_ACTIVE_PER_RECIPIENT}`,
    recipientTired: sql`${sentToday} >= ${ONE_TIME_EMAILS_PER_RECIPIENT_PER_DAY}`,
    accountBusy: sql`${startedThisHour} >= ${ONE_TIME_SEQUENCES_PER_ACCOUNT_PER_HOUR}`,
  };
}

/** Whether the payment's row is in `status`, as a SQL test. */
function rowIs(db: Db, failedPaymentId: string, status: string, negate = false) {
  const row = db
    .select({ one: failedPayments.id })
    .from(failedPayments)
    .where(
      and(
        eq(failedPayments.id, failedPaymentId),
        negate ? ne(failedPayments.status, status) : eq(failedPayments.status, status),
      ),
    );
  return sql`exists ${row}`;
}

/**
 * Statements in the money write, not reads before it, so a burst of failures cannot all pass. A busy recipient makes
 * this one WAIT, with no steps, until the recovery tick starts it. Over the other limits the steps record the reason
 * and it is never emailed, though a later payment still recovers it.
 */
export function buildOneTimeEmailCaps(db: Db, input: CapInput): MoneyWriteBatch {
  const { failedPaymentId, now } = input;
  const { recipientBusy, recipientTired, accountBusy } = capTests(db, input, [
    FAILED_PAYMENT_STATUS_ACTIVE,
    FAILED_PAYMENT_STATUS_WAITING,
  ]);
  const ownPendingSteps = and(
    eq(recoverySteps.failedPaymentId, failedPaymentId),
    isNull(recoverySteps.result),
  );
  return [
    db
      .update(failedPayments)
      .set({ status: FAILED_PAYMENT_STATUS_WAITING })
      .where(
        and(
          eq(failedPayments.id, failedPaymentId),
          eq(failedPayments.status, FAILED_PAYMENT_STATUS_ACTIVE),
          recipientBusy,
        ),
      ),
    db
      .delete(recoverySteps)
      .where(
        and(
          eq(recoverySteps.failedPaymentId, failedPaymentId),
          rowIs(db, failedPaymentId, FAILED_PAYMENT_STATUS_WAITING),
        ),
      ),
    db
      .update(recoverySteps)
      .set({ result: EMAIL_SKIPPED_RECIPIENT_LIMIT })
      .where(and(ownPendingSteps, recipientTired)),
    db
      .update(recoverySteps)
      .set({ result: EMAIL_SKIPPED_ACCOUNT_LIMIT })
      .where(and(ownPendingSteps, accountBusy)),
    db
      .update(failedPayments)
      .set({ status: FAILED_PAYMENT_STATUS_UNRECOVERED, resolvedAt: now })
      .where(
        and(
          eq(failedPayments.id, failedPaymentId),
          eq(failedPayments.status, FAILED_PAYMENT_STATUS_ACTIVE),
          sql`exists ${db
            .select({ one: recoverySteps.id })
            .from(recoverySteps)
            .where(
              and(
                eq(recoverySteps.failedPaymentId, failedPaymentId),
                isNotNull(recoverySteps.result),
              ),
            )}`,
        ),
      ),
  ];
}

/** Starts only while every limit allows; otherwise the inserted steps are removed in the same write. */

export function buildWaitingStartBatch(
  db: Db,
  input: CapInput & { declineCategory: DeclineCategory; kind: string },
): MoneyWriteBatch {
  const { accountId, failedPaymentId, now } = input;
  const { recipientBusy, recipientTired, accountBusy } = capTests(db, input, [
    FAILED_PAYMENT_STATUS_ACTIVE,
  ]);
  return [
    db
      .update(failedPayments)
      .set({ status: FAILED_PAYMENT_STATUS_ACTIVE })
      .where(
        and(
          eq(failedPayments.id, failedPaymentId),
          eq(failedPayments.accountId, accountId),
          eq(failedPayments.status, FAILED_PAYMENT_STATUS_WAITING),
          sql`not (${recipientBusy})`,
          sql`not (${recipientTired})`,
          sql`not (${accountBusy})`,
        ),
      ),
    ...buildRecoveryStepInserts(
      db,
      planRecoverySteps({
        failedPaymentId,
        accountId,
        declineCategory: input.declineCategory,
        detectedAt: now,
        kind: input.kind,
      }),
    ),
    db
      .delete(recoverySteps)
      .where(
        and(
          eq(recoverySteps.failedPaymentId, failedPaymentId),
          rowIs(db, failedPaymentId, FAILED_PAYMENT_STATUS_ACTIVE, true),
        ),
      ),
  ];
}
