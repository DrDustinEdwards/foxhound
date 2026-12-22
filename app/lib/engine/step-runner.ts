import { formatMoney } from "@dustinedwards/site-runtime/money";
import { and, eq, isNull } from "drizzle-orm";

import { type Db, recoverySteps } from "~/db";

import { loadSlackCustomer, postToSlack, resolveSlackTarget } from "~/lib/notify/slack.server";
import { isEmailStep, isRetryStep } from "~/lib/recovery/schedule";
import {
  afterPermanentFailure,
  afterTransientFailure,
  classifyRetryError,
  classifyRetryStatus,
  type RetryResult,
  type StepStatePatch,
} from "~/lib/recovery/step-state";

// Step-run deciders: given a step's side-effect outcome, decide the recovery_steps patch and whether a recovery
// must be recorded. executeRetryStep and executeEmailStep wrap these with the live Stripe and email calls and
// persistence, and both post to Slack through notifySlack.

/** Claim-on-write: the update lands only while the step has not executed, so no second caller can redo it. Plain db, not the money DO. */
export function updateUnexecutedStep(
  db: Db,
  stepId: string,
  set: Partial<typeof recoverySteps.$inferInsert>,
) {
  return db
    .update(recoverySteps)
    .set(set)
    .where(and(eq(recoverySteps.id, stepId), isNull(recoverySteps.executedAt)));
}

export type StepAction = "retry" | "email";

export function stepAction(stepType: string): StepAction | null {
  if (isRetryStep(stepType)) return "retry";
  if (isEmailStep(stepType)) return "email";
  return null;
}

export interface RetryAttempt {
  invoiceStatus?: string | null;
  error?: unknown;
  threw?: boolean;
  /** Not charged: the invoice read just before the charge was not payable; its status. */
  invoiceClosedStatus?: string;
  stripeRetrying?: boolean;
  /** Not charged: the customer pays this invoice by hand, so no stored card is Foxhound's to charge. */
  handPaid?: boolean;
  /** Not charged: the card has already been tried MAX_CARD_ATTEMPTS_PER_INVOICE times on this invoice. */
  attemptLimit?: boolean;
  /** Not charged: the invoice's subscription has ended. */
  subscriptionEnded?: boolean;
}

export interface RetryStepDecision {
  retryResult: RetryResult;
  patch: Pick<StepStatePatch, "executedAt" | "result"> & { retryResult: RetryResult };
  recovered: boolean;
}

/** Decide a retry step's outcome. A failed retry is not rescheduled with backoff; it resolves the step and the sequence moves on. */
export function decideRetryStep(attempt: RetryAttempt, now: Date): RetryStepDecision {
  const retryResult: RetryResult = attempt.threw
    ? classifyRetryError(attempt.error)
    : classifyRetryStatus(attempt.invoiceStatus);
  const recovered = retryResult === "retry_succeeded";
  return {
    retryResult,
    patch: { executedAt: now, result: retryResult, retryResult },
    recovered,
  };
}

export interface SendAttempt {
  ok: boolean;
  permanent?: boolean;
  error?: string;
}

/** Decide the patch after an email send attempt: success marks the step sent; a transient failure runs the
 *  backoff (up to SEND_MAX_ATTEMPTS, then terminal email_failed); a permanent failure is terminal. */
export function decideEmailStep(
  step: { attemptCount: number },
  attempt: SendAttempt,
  now: Date,
): StepStatePatch {
  if (attempt.ok) {
    return {
      attemptCount: step.attemptCount + 1,
      lastAttemptError: null,
      nextRetryAt: null,
      executedAt: now,
      result: "email_sent",
    };
  }
  const error = attempt.error ?? "send failed";
  return attempt.permanent
    ? afterPermanentFailure(step.attemptCount, error, now)
    : afterTransientFailure(step.attemptCount, error, now);
}

/** Post a step's Slack event. The gate runs first (demo account, toggle off, no webhook), so the customer is read
 *  only for an account that will receive a post. Never throws. */
export async function notifySlack(
  env: Env,
  ctx: { accountId: string; failedPaymentId: string; amountCents: number; currency: string },
  event: { type: "email_sent" | "payment_recovered"; stepType: string },
): Promise<void> {
  const target = await resolveSlackTarget(env, ctx.accountId);
  if (target.status !== "ready") return;
  const customer = await loadSlackCustomer(
    env,
    ctx.accountId,
    ctx.failedPaymentId,
    "Unknown customer",
  );
  if (!customer) return;
  await postToSlack(target.webhookUrl, {
    ...event,
    customerEmail: customer.customerEmail,
    customerName: customer.customerName,
    amount: formatMoney(ctx.amountCents, ctx.currency),
  });
}
