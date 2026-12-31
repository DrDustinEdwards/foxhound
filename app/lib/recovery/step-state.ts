import {
  type DeclineCategory,
  SEND_MAX_ATTEMPTS,
  SEND_RETRY_BACKOFF_MINUTES,
} from "~/lib/constants";
import { applyNetworkAdvice, classifyDecline, pickDeclineCode } from "~/lib/recovery/decline";
import { isEmailStep } from "~/lib/recovery/schedule";

// The recovery_steps send-attempt state machine.

const MIN_MS = 60_000;

/** The columns a state transition sets on a recovery_steps row. */
export interface StepStatePatch {
  attemptCount: number;
  lastAttemptError: string | null;
  nextRetryAt: Date | null;
  executedAt: Date | null;
  result: string | null;
}

/** How a transient failure is bounded: how many attempts before the step goes
 *  terminal, and what result it lands on when it does. */
interface TransientFailurePolicy {
  maxAttempts: number;
  terminalResult: string;
}

/**
 * The generic bounded-retry transition. Leaving it unexecuted is what makes stepDueCondition pick
 * it up again, and what keeps it "pending" for the exhausted-sequence sweep so a sequence still
 * waiting on a backoff is never flipped.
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
/** A one-time payment's email given up on: Stripe could not confirm, over a bounded wait, that it was still owed. */
export const EMAIL_SKIPPED_UNCONFIRMED = "email_skipped_unconfirmed";
/** A Checkout payment's emails ended: the checkout expired and nothing is left to send the customer back to. */
export const EMAIL_SKIPPED_CHECKOUT_CLOSED = "email_skipped_checkout_closed";

/** Not sent: the customer opted out, or their address bounced or complained (email/suppression.ts). */
export const EMAIL_SKIPPED_SUPPRESSED = "email_skipped_suppressed";

/** Not sent, because the customer was asked for this payment in another payment's email (cron/due-together.ts). That
 *  email is the one counted as sent; its opens and clicks are stamped on this step too. */
export const EMAIL_COVERED = "email_covered";

/** Why a failed one-time payment's emails never started, kept as the result of the steps it would have had. Its
 *  recipient is whatever the payer typed, so these are the guards against mailing a stranger. */
export const EMAIL_SKIPPED_BLOCKED = "email_skipped_blocked";
export const EMAIL_SKIPPED_FRAUD_DECLINE = "email_skipped_fraud_decline";
export const EMAIL_SKIPPED_RECIPIENT_LIMIT = "email_skipped_recipient_limit";
export const EMAIL_SKIPPED_ACCOUNT_LIMIT = "email_skipped_account_limit";
/** The merchant's Foxhound bill was overdue when the payment failed (billing/overdue.ts). */
export const EMAIL_SKIPPED_BILL_OVERDUE = "email_skipped_bill_overdue";
/** A store subscription's payment: the store takes the new card, so Foxhound sends no link of its own. */
export const EMAIL_SKIPPED_STORE_SUBSCRIPTION = "email_skipped_store_subscription";
/** The payment was already too old to chase when recovery was first turned on (settings/start-recovery.server.ts). */
export const SKIPPED_TOO_OLD = "skipped_too_old";
/** The recovery was canceled, or a newer card replaced the one this step charges. */
export const STEP_CANCELLED = "cancelled";
export const NOT_STARTED_RESULTS: string[] = [
  EMAIL_SKIPPED_BLOCKED,
  EMAIL_SKIPPED_FRAUD_DECLINE,
  EMAIL_SKIPPED_RECIPIENT_LIMIT,
  EMAIL_SKIPPED_ACCOUNT_LIMIT,
  EMAIL_SKIPPED_BILL_OVERDUE,
  EMAIL_SKIPPED_STORE_SUBSCRIPTION,
  SKIPPED_TOO_OLD,
];

/** What an executed step's result reads when it did nothing: it was canceled, its send failed, another email covered it, or it was held
 *  because the account's customer emails are off (every test account's are) or because of a one-time payment guard.
 *  No count of emails sent includes one. */
export const NO_EFFECT_RESULTS: string[] = [
  STEP_CANCELLED,
  "email_failed",
  EMAIL_COVERED,
  EMAIL_SKIPPED_SENDS_OFF,
  EMAIL_SKIPPED_ONE_TIME_OFF,
  EMAIL_SKIPPED_UNCONFIRMED,
  EMAIL_SKIPPED_CHECKOUT_CLOSED,
  EMAIL_SKIPPED_SUPPRESSED,
  ...NOT_STARTED_RESULTS,
];

/** Whether a step ran and took effect: for an email, it mailed the customer. A step that ran and has no result yet
 *  counts. */
export function stepTookEffect(step: { executedAt: unknown; result: string | null }): boolean {
  return step.executedAt !== null && !NO_EFFECT_RESULTS.includes(step.result ?? "");
}

/** Next state after a PERMANENT send failure: terminal immediately. */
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

/** What a retry step ended as. The retry_skipped_* results are terminal: no charge was made (engine/retry-step.ts, card-change.ts). */
export type RetryResult =
  | "retry_succeeded"
  | "retry_card_declined"
  | "retry_error"
  | "retry_failed"
  /** The account has no usable connected-account token, so the charge was never attempted. */
  | "retry_no_connection"
  /** An expired card that has not changed since the decline, or whose change could not be checked. */
  | "retry_skipped_card_unchanged"
  | "retry_skipped_unverified"
  /** The customer has a lost dispute with this account, or one still open. */
  | "retry_skipped_dispute_lost"
  | "retry_skipped_dispute_open"
  /** The account's recovery switch is off (accounts.live_sends_enabled), as email_skipped_sends_off. */
  | "retry_skipped_recovery_off"
  /** The card has been tried on this invoice as often as the card networks allow. */
  | "retry_skipped_attempt_limit"
  /** The declined charge carried the network advice code do_not_try_again. */
  | "retry_skipped_do_not_try_again"
  /** The row's decline is one no retry can fix (fraud, revoked, unknown). */
  | "retry_skipped_hard_decline"
  /** Stripe reported the invoice paid, void or otherwise not payable when read just before the charge. */
  | "retry_skipped_invoice_closed"
  /** The invoice's subscription has ended. */
  | "retry_skipped_subscription_ended"
  /** Stripe still has its own attempt scheduled on the invoice. */
  | "retry_skipped_stripe_retrying"
  /** The customer pays the invoice by hand (collection_method send_invoice). */
  | "retry_skipped_hand_paid";

/** Classify a completed invoices.pay call by the resulting invoice status. */
export function classifyRetryStatus(invoiceStatus: string | null | undefined): RetryResult {
  return invoiceStatus === "paid" ? "retry_succeeded" : "retry_failed";
}

/** Classify a thrown Stripe error: card errors are declines, others are errors. */
export function classifyRetryError(err: unknown): RetryResult {
  const type = (err as { type?: string } | null)?.type;
  return type === "StripeCardError" ? "retry_card_declined" : "retry_error";
}

/**
 * Stripe refused the charge request because another request with the same idempotency key is in
 * flight (or was sent with other parameters, which a retry step never does).
 */
export function isIdempotencyConflict(err: unknown): boolean {
  const e = err as { type?: string; code?: string } | null;
  return e?.type === "StripeIdempotencyError" || e?.code === "idempotency_key_in_use";
}

/** What a declined retry's card error says, classified as intake classifies a
 *  charge: the specific decline code over the generic one, then the network
 *  advice over the code (decline.ts). */
export interface RetryDeclineReading {
  declineCode: string | null;
  declineCategory: DeclineCategory;
  networkAdviceCode: string | null;
  networkDeclineCode: string | null;
}

/** The decline a thrown card error carries, or null for any other error. */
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

// Foxhound has to apply the same two gates in two places: the route component, to decide which
// buttons render, and the server dispatcher, to refuse a hand-crafted POST that the button would
// not have offered.

/** The step-row fields the two selectors read. Structural rather than the schema
 *  row type, so a loader row, a demo row and a test fixture all satisfy it. */
interface ManualActionStepRow {
  executedAt: Date | null;
  result: string | null;
  stepType: string;
  aiSubject: string | null;
  aiBodyHtml: string | null;
}

/** The first step not yet run. Deliberately not filtered by due time. */
export function nextPendingStep<T extends ManualActionStepRow>(steps: readonly T[]): T | null {
  return steps.find((s) => s.executedAt === null && s.result === null) ?? null;
}

/** The last executed email step that has a stored subject and body, for "Resend last email". */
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
