// Pure builders for the manual payment actions; manual-actions.server.ts commits each through the money-write DO.

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { MoneyWriteBatch } from "~/db/money-write";
import { type Db, failedPayments, recoverySteps } from "~/db";
import {
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_CANCELLED,
  FAILED_PAYMENT_STATUS_WAITING,
  MANUAL_ATTRIBUTION_KIND,
} from "~/lib/constants";
import { buildRecoveryBatch } from "./record-recovery";

export interface SaveNoteInput {
  accountId: string;
  failedPaymentId: string;
  note: string;
}

export function buildSaveNoteBatch(db: Db, input: SaveNoteInput): MoneyWriteBatch {
  return [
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

/** Its own label, so resends by hand are one WHERE clause. */
export const TEMPLATE_LABEL_RESEND = "recovery_resend";

const RESEND_STEP_TYPE = "email_resend";

/**
 * One per send, not per submission: the send precedes the write, so a double click makes two real sends, and
 * collapsing their rows would hide mail that reached the customer.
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

/** An executed `email_resend` step with no step number. */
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
 * buildRecoveryBatch is the one writer of recovered_payments. Never billable: `manual` is not in
 * BILLABLE_ATTRIBUTION_KINDS, so `attributed_at` stays NULL.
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
      .set({ result: "cancelled" })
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
 * The payment goes terminal and, only when that claim took, its unexecuted steps are canceled, which stops the
 * engine: `stepDueCondition` requires `result IS NULL`.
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
