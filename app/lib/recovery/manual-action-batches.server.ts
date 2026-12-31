// The money-write batches behind the manual payment-detail actions
// (manual-actions.server.ts): note, resend, mark recovered and stop recovery.
// Pure builders; the dispatcher commits each through the money-write DO.

import { and, eq, inArray, isNull, sql, gte, lt } from "drizzle-orm";
import type { MoneyWriteBatch } from "~/db/money-write";
import { type Db, failedPayments, recoverySteps, moneyWriteKeys } from "~/db";
import {
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_CANCELLED,
  FAILED_PAYMENT_STATUS_WAITING,
  MANUAL_ATTRIBUTION_KIND,
} from "~/lib/constants";
import { buildRecoveryBatch } from "./record-recovery";
import { STEP_CANCELLED } from "./step-state";

export interface SaveNoteInput {
  accountId: string;
  failedPaymentId: string;
  note: string;
}

export function buildSaveNoteBatch(db: Db, input: SaveNoteInput): MoneyWriteBatch {
  // A note's key is new on every save and never replayed, so it is not kept: saving a note twice is harmless.
  const ownKeys = `manual:note:${input.failedPaymentId}:`;
  return [
    db
      .delete(moneyWriteKeys)
      .where(
        and(
          eq(moneyWriteKeys.scope, input.accountId),
          gte(moneyWriteKeys.key, ownKeys),
          lt(moneyWriteKeys.key, `${ownKeys}\uffff`),
        ),
      ),
    db
      .update(failedPayments)
      .set({ notes: input.note || null })
      .where(
        and(
          eq(failedPayments.id, input.failedPaymentId),
          eq(failedPayments.accountId, input.accountId),
        ),
      ),
  ];
}

/** email_sends.template label for a merchant-initiated resend. Distinct from the
 *  engine's own labels so "how much mail was resent by hand" is one WHERE clause. */
export const TEMPLATE_LABEL_RESEND = "recovery_resend";

export const RESEND_STEP_TYPE = "email_resend";

/**
 * The resend key's repeat token: one per send, not per submission. The send precedes the write, so a double click
 * makes two real sends, and collapsing their rows would hide mail that reached the customer.
 */
export function resendRepeatToken(
  providerMessageId: string | null,
  stepId: string,
  now: Date,
): string {
  return providerMessageId ?? `${stepId}:${now.getTime()}`;
}

export interface ResendStepInput {
  accountId: string;
  failedPaymentId: string;
  subject: string;
  bodyHtml: string;
  providerMessageId: string | null;
  now: Date;
}

/** The resend's timeline row: an executed `email_resend` step with no step number. */
export function buildResendStepBatch(db: Db, input: ResendStepInput): MoneyWriteBatch {
  return [
    db.insert(recoverySteps).values({
      accountId: input.accountId,
      failedPaymentId: input.failedPaymentId,
      stepType: RESEND_STEP_TYPE,
      stepNumber: null,
      scheduledAt: input.now,
      executedAt: input.now,
      result: "email_sent",
      aiSubject: input.subject,
      aiBodyHtml: input.bodyHtml,
    }),
  ];
}

export interface MarkRecoveredInput {
  accountId: string;
  failedPaymentId: string;
  amountCents: number;
  currency: string;
  now: Date;
}

/**
 * Mark as recovered, as one atomic batch through buildRecoveryBatch, the one writer of recovered_payments. Never
 * billable: the `manual` attribution kind is not in BILLABLE_ATTRIBUTION_KINDS, so `attributed_at` stays NULL and
 * every billing predicate skips the row.
 */
export function buildMarkRecoveredBatch(db: Db, input: MarkRecoveredInput): MoneyWriteBatch {
  const paymentIsRecovered = sql`exists (select 1 from ${failedPayments} where ${failedPayments.id} = ${input.failedPaymentId} and ${failedPayments.accountId} = ${input.accountId} and ${failedPayments.status} = ${"recovered"})`;
  return [
    db
      .update(failedPayments)
      .set({ status: "recovered", resolvedAt: input.now })
      .where(
        and(
          eq(failedPayments.id, input.failedPaymentId),
          eq(failedPayments.accountId, input.accountId),
          eq(failedPayments.status, FAILED_PAYMENT_STATUS_ACTIVE),
        ),
      ),
    ...buildRecoveryBatch(db, {
      accountId: input.accountId,
      failedPaymentId: input.failedPaymentId,
      amountCents: input.amountCents,
      currency: input.currency,
      recoveredAt: input.now,
      attribution: { kind: MANUAL_ATTRIBUTION_KIND, ref: null },
      recoveredByStepId: null,
      recoveryMethod: MANUAL_ATTRIBUTION_KIND,
      idempotencyKey: input.failedPaymentId,
    }),
    db
      .update(recoverySteps)
      .set({ result: STEP_CANCELLED })
      .where(
        and(
          eq(recoverySteps.failedPaymentId, input.failedPaymentId),
          eq(recoverySteps.accountId, input.accountId),
          isNull(recoverySteps.executedAt),
          paymentIsRecovered,
        ),
      ),
  ];
}

export interface StopRecoveryInput {
  accountId: string;
  failedPaymentId: string;
  now: Date;
}

/**
 * Stop recovery, as one atomic batch: the payment goes terminal and its unexecuted steps are canceled, the steps
 * only when the payment's claim took. Canceling the steps is what stops the engine: `stepDueCondition` requires
 * `result IS NULL`.
 */
export function buildStopRecoveryBatch(db: Db, input: StopRecoveryInput): MoneyWriteBatch {
  const paymentIsCancelled = sql`exists (select 1 from ${failedPayments} where ${failedPayments.id} = ${input.failedPaymentId} and ${failedPayments.accountId} = ${input.accountId} and ${failedPayments.status} = ${FAILED_PAYMENT_STATUS_CANCELLED})`;
  return [
    db
      .update(failedPayments)
      .set({ status: FAILED_PAYMENT_STATUS_CANCELLED, resolvedAt: input.now })
      .where(
        and(
          eq(failedPayments.id, input.failedPaymentId),
          eq(failedPayments.accountId, input.accountId),
          // A one-time payment still waiting its turn has no steps, and stops the same way.
          inArray(failedPayments.status, [
            FAILED_PAYMENT_STATUS_ACTIVE,
            FAILED_PAYMENT_STATUS_WAITING,
          ]),
        ),
      ),
    db
      .update(recoverySteps)
      .set({ result: FAILED_PAYMENT_STATUS_CANCELLED })
      .where(
        and(
          eq(recoverySteps.failedPaymentId, input.failedPaymentId),
          eq(recoverySteps.accountId, input.accountId),
          isNull(recoverySteps.executedAt),
          paymentIsCancelled,
        ),
      ),
  ];
}
