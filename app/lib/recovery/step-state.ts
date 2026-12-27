import {
  type DeclineCategory,
  SEND_MAX_ATTEMPTS,
  SEND_RETRY_BACKOFF_MINUTES,
} from "~/lib/constants";
import { applyNetworkAdvice, classifyDecline, pickDeclineCode } from "~/lib/recovery/decline";
import { isEmailStep } from "~/lib/recovery/schedule";

// The recovery_steps send-attempt state machine.

const MIN_MS = 60_000;

export interface StepStatePatch {
  attemptCount: number;
  lastAttemptError: string | null;
  nextRetryAt: Date | null;
  executedAt: Date | null;
  result: string | null;
}

/** How many attempts before a step goes terminal, and the result it lands on. */
interface TransientFailurePolicy {
  maxAttempts: number;
  terminalResult: string;
}

/**
 * Left unexecuted so stepDueCondition picks it up again, and so the exhausted-sequence sweep never flips a
 * sequence still waiting on a backoff.
 */
export function afterTransientFailureWith(
  attemptCount: number,
  error: string,
  now: Date,
  policy: TransientFailurePolicy,
): StepStatePatch {
  const newCount = attemptCount + 1;
  if (newCount >= policy.maxAttempts) {
    return {
      attemptCount: newCount,
      lastAttemptError: error,
      nextRetryAt: null,
      executedAt: now,
      result: policy.terminalResult,
    };
  }
  const idx = Math.min(newCount - 1, SEND_RETRY_BACKOFF_MINUTES.length - 1);
  const backoffMin = SEND_RETRY_BACKOFF_MINUTES[idx];
  return {
    attemptCount: newCount,
    lastAttemptError: error,
    nextRetryAt: new Date(now.getTime() + backoffMin * MIN_MS),
    executedAt: null,
    result: null,
  };
}

export function afterTransientFailure(
  attemptCount: number,
  error: string,
  now: Date,
): StepStatePatch {
  return afterTransientFailureWith(attemptCount, error, now, {
    maxAttempts: SEND_MAX_ATTEMPTS,
    terminalResult: "email_failed",
  });
}

export const EMAIL_SKIPPED_SENDS_OFF = "email_skipped_sends_off";
/** The merchant turned one-time payment emails off after this payment's emails were planned. */
export const EMAIL_SKIPPED_ONE_TIME_OFF = "email_skipped_one_time_off";
/** A one-time payment's email given up on: Stripe could not confirm in time that it was still owed. */
export const EMAIL_SKIPPED_UNCONFIRMED = "email_skipped_unconfirmed";
/** The checkout expired, so there is nothing to send the customer back to. */
export const EMAIL_SKIPPED_CHECKOUT_CLOSED = "email_skipped_checkout_closed";

/** The customer was asked for this payment in another payment's email (cron/due-together.ts), which counts as the
 *  send; its opens and clicks are stamped here too. */
export const EMAIL_COVERED = "email_covered";

/** Why a one-time payment's emails never started. The recipient is whatever the payer typed, so these guard
 *  against mailing a stranger. */
export const EMAIL_SKIPPED_BLOCKED = "email_skipped_blocked";
export const EMAIL_SKIPPED_FRAUD_DECLINE = "email_skipped_fraud_decline";
export const EMAIL_SKIPPED_RECIPIENT_LIMIT = "email_skipped_recipient_limit";
export const EMAIL_SKIPPED_ACCOUNT_LIMIT = "email_skipped_account_limit";
/** The Foxhound bill was overdue when the payment failed. */
export const EMAIL_SKIPPED_BILL_OVERDUE = "email_skipped_bill_overdue";
/** Already too old to chase when recovery was first turned on. */
export const SKIPPED_TOO_OLD = "skipped_too_old";
export const NOT_STARTED_RESULTS: string[] = [
  EMAIL_SKIPPED_BLOCKED,
  EMAIL_SKIPPED_FRAUD_DECLINE,
  EMAIL_SKIPPED_RECIPIENT_LIMIT,
  EMAIL_SKIPPED_ACCOUNT_LIMIT,
  EMAIL_SKIPPED_BILL_OVERDUE,
  SKIPPED_TOO_OLD,
];

/** Results of an executed step that did nothing. No count of emails sent includes one. */
export const NO_EFFECT_RESULTS: string[] = [
  "cancelled",
  "email_failed",
  EMAIL_COVERED,
  EMAIL_SKIPPED_SENDS_OFF,
  EMAIL_SKIPPED_ONE_TIME_OFF,
  EMAIL_SKIPPED_UNCONFIRMED,
  EMAIL_SKIPPED_CHECKOUT_CLOSED,
  ...NOT_STARTED_RESULTS,
];

/** For an email, it mailed the customer. A step with no result yet counts. */
export function stepTookEffect(step: { executedAt: unknown; result: string | null }): boolean {
  return step.executedAt !== null && !NO_EFFECT_RESULTS.includes(step.result ?? "");
}

export function afterPermanentFailure(
  attemptCount: number,
  error: string,
  now: Date,
): StepStatePatch {
  return {
    attemptCount: attemptCount + 1,
    lastAttemptError: error,
    nextRetryAt: null,
    executedAt: now,
    result: "email_failed",
  };
}

/** The retry_skipped_* results are terminal: no charge was made. */
export type RetryResult =
  | "retry_succeeded"
  | "retry_card_declined"
  | "retry_error"
  | "retry_failed"
  /** No usable connected-account token, so never attempted. */
  | "retry_no_connection"
  /** An expired card unchanged since the decline, or whose change could not be checked. */
  | "retry_skipped_card_unchanged"
  | "retry_skipped_unverified"
  | "retry_skipped_dispute_lost"
  | "retry_skipped_dispute_open"
  /** accounts.live_sends_enabled is off. */
  | "retry_skipped_recovery_off"
  /** Card network retry limit. */
  | "retry_skipped_attempt_limit"
  /** Network advice code. */
  | "retry_skipped_do_not_try_again"
  /** No retry can fix it (fraud, revoked, unknown). */
  | "retry_skipped_hard_decline"
  /** Not payable when read just before the charge. */
  | "retry_skipped_invoice_closed"
  | "retry_skipped_subscription_ended"
  /** Stripe still has its own attempt scheduled. */
  | "retry_skipped_stripe_retrying"
  /** collection_method send_invoice. */
  | "retry_skipped_hand_paid";

export function classifyRetryStatus(invoiceStatus: string | null | undefined): RetryResult {
  return invoiceStatus === "paid" ? "retry_succeeded" : "retry_failed";
}

export function classifyRetryError(err: unknown): RetryResult {
  const type = (err as { type?: string } | null)?.type;
  return type === "StripeCardError" ? "retry_card_declined" : "retry_error";
}

/** Another request with the same idempotency key is in flight. */
export function isIdempotencyConflict(err: unknown): boolean {
  const e = err as { type?: string; code?: string } | null;
  return e?.type === "StripeIdempotencyError" || e?.code === "idempotency_key_in_use";
}

/** Classified as intake classifies a charge: specific decline code over generic, then network advice over that. */
export interface RetryDeclineReading {
  declineCode: string | null;
  declineCategory: DeclineCategory;
  networkAdviceCode: string | null;
  networkDeclineCode: string | null;
}

/** Null unless a card error. */
export function readRetryDecline(err: unknown): RetryDeclineReading | null {
  const e = err as {
    type?: string;
    code?: string;
    decline_code?: string;
    network_advice_code?: string;
    network_decline_code?: string;
  } | null;
  if (e?.type !== "StripeCardError") return null;
  const declineCode = pickDeclineCode([e.decline_code, e.code]);
  const networkAdviceCode = e.network_advice_code ?? null;
  return {
    declineCode,
    declineCategory: applyNetworkAdvice(classifyDecline(declineCode), networkAdviceCode),
    networkAdviceCode,
    networkDeclineCode: e.network_decline_code ?? null,
  };
}

// Shared gates: which buttons render, and the server's refusal of a hand-crafted POST.

/** Structural, so loader rows, demo rows and test fixtures all satisfy it. */
interface ManualActionStepRow {
  executedAt: Date | null;
  result: string | null;
  stepType: string;
  aiSubject: string | null;
  aiBodyHtml: string | null;
}

/** Deliberately not filtered by due time. */
export function nextPendingStep<T extends ManualActionStepRow>(steps: readonly T[]): T | null {
  return steps.find((s) => s.executedAt === null && s.result === null) ?? null;
}

export function lastResendableEmailStep<T extends ManualActionStepRow>(
  steps: readonly T[],
): T | null {
  const resendable = steps.filter(
    (s) => s.executedAt !== null && isEmailStep(s.stepType) && s.aiSubject && s.aiBodyHtml,
  );
  return resendable.reduce<T | null>((best, step) => {
    if (best === null) return step;
    // >= keeps the later array position on an exact tie.
    return step.executedAt!.getTime() >= best.executedAt!.getTime() ? step : best;
  }, null);
}
