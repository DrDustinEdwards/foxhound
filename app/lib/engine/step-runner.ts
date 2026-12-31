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
  EMAIL_SKIPPED_SUPPRESSED,
  stepTookEffect,
  type RetryResult,
  type StepStatePatch,
} from "~/lib/recovery/step-state";

// Pure step deciders, plus the claim-on-write update and Slack post that both executors share.

/** Lands only while the step has not executed, so no second caller can redo it. Over a step canceled meanwhile, only what
 *  took effect lands (a charge made, an email sent): a backoff would make the canceled step due again. */
export function updateUnexecutedStep(
  db: Db,
  stepId: string,
  set: Partial<typeof recoverySteps.$inferInsert> & Pick<StepStatePatch, "executedAt" | "result">,
) {
  return db
    .update(recoverySteps)
    .set(set)
    .where(
      and(
        eq(recoverySteps.id, stepId),
        isNull(recoverySteps.executedAt),
        stepTookEffect(set) ? undefined : isNull(recoverySteps.result),
      ),
    );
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

/** A failed retry is not rescheduled; it resolves the step and the sequence moves on. */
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
  /** The address is suppressed: the step is done, and nothing was sent. */
  suppressed?: boolean;
  permanent?: boolean;
  error?: string;
}

/** A transient failure backs off up to SEND_MAX_ATTEMPTS, then is terminal email_failed. */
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
      result: attempt.suppressed ? EMAIL_SKIPPED_SUPPRESSED : "email_sent",
    };
  }
  const error = attempt.error ?? "send failed";
  return attempt.permanent
    ? afterPermanentFailure(step.attemptCount, error, now)
    : afterTransientFailure(step.attemptCount, error, now);
}

/** The gate runs first, so the customer is read only for an account that will receive a post. Never throws. */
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
