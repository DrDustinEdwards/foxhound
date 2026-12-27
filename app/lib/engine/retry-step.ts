import type Stripe from "stripe";
import { changedRows, type Db, getDb } from "~/db";
import type { DeclineCategory } from "~/lib/constants";
import { executeMoneyWrite } from "~/lib/money/execute";
import { isRetryable } from "~/lib/recovery/decline";
import { buildStopRecoveryBatch } from "~/lib/recovery/manual-action-batches.server";
import {
  reconcileRetryRecovery as reconcileRetryRecoveryReal,
  type RetryReconciliationInput,
} from "~/lib/recovery/record-recovery";
import {
  isIdempotencyConflict,
  readRetryDecline,
  type RetryDeclineReading,
  type RetryResult,
  type StepStatePatch,
} from "~/lib/recovery/step-state";
import { type ConnectionCredential, reachConnection } from "~/lib/stripe/connection-client";
import { invoiceSubscription } from "~/lib/stripe/invoice-charge";
import { buildDeclineRefreshBatch } from "~/lib/webhooks/batches";
import {
  type CardChangeVerdict,
  cardAttemptsUsedUp,
  checkCardChanged,
  retryNeedsChangedCard,
} from "./card-change";
import {
  decideRetryStep,
  notifySlack,
  type RetryAttempt,
  updateUnexecutedStep,
} from "./step-runner";

// The recovery_steps write is a plain db.batch; only reconcileRetryRecovery rides the money-write DO.
// Exactly-once under overlapping or redelivered ticks: the charge carries a Stripe idempotency key and the step
// patch is conditional on executed_at IS NULL. The invoice.payment_succeeded webhook is the SOLE recorder of a
// recovery and owner of the 'recovered' flip. reconcileRetryRecovery only UPDATEs (for a webhook that landed
// before this patch), so it cannot collide with the webhook's insert. See record-recovery.ts.

/** The connection's token is encrypted; never log it decrypted. */
export interface RetryStepContext {
  stepId: string;
  failedPaymentId: string;
  accountId: string;
  invoiceId: string;
  amountCents: number;
  currency: string;
  connection: ConnectionCredential;
  /** failed_payments.decline_category; an expired card's retry charges only a changed card (card-change.ts). */
  declineCategory: string;
  /** failed_payments.network_advice_code. "do_not_try_again" stops the retry whatever the category says. */
  networkAdviceCode?: string | null;
  /** The card the customer just saved, on a retry_new_card step: it is charged itself, whatever the last card's decline was. */
  paymentMethodId?: string | null;
  /** How many of the payment's retries Foxhound has already charged. */
  chargesMade?: number;
  /** The account's recovery switch is off (cron/due-steps.ts recoveryOff): the step ends with no charge. */
  recoveryOff?: boolean;
}

/** Stable per step, so a redelivered tick cannot double charge. */
export function retryIdempotencyKey(stepId: string): string {
  return `foxhound_retry_${stepId}`;
}

export function buildRetryStepPatch(
  db: Db,
  stepId: string,
  patch: Pick<StepStatePatch, "executedAt" | "result"> & { retryResult: string },
) {
  return updateUnexecutedStep(db, stepId, {
    executedAt: patch.executedAt,
    result: patch.result,
    retryResult: patch.retryResult,
  });
}

/** For a retry that could not be attempted: carries the bounded-retry state. */
export function buildRetryAttemptPatch(db: Db, stepId: string, patch: StepStatePatch) {
  return updateUnexecutedStep(db, stepId, { ...patch, retryResult: patch.result });
}

/** Stripe's two final subscription statuses. */
export const ENDED_SUBSCRIPTION: Stripe.Subscription.Status[] = ["canceled", "incomplete_expired"];

/** The invoice bills a subscription that has ended, which Stripe leaves open. */
export async function subscriptionHasEnded(
  stripe: Stripe,
  invoice: Stripe.Invoice,
): Promise<boolean> {
  const subscription = await invoiceSubscription(stripe, invoice);
  return subscription !== null && ENDED_SUBSCRIPTION.includes(subscription.status);
}

/**
 * The invoice is read first: only an open or uncollectible one is charged, and only once Stripe has no attempt of
 * its own scheduled (a just-saved card does not wait: once it pays, Stripe has nothing left to try). Nor one
 * whose subscription has ended, which Stripe leaves open: the customer no longer has what it bills for.
 */
export async function payInvoiceWithClient(
  stripe: Stripe,
  ctx: RetryStepContext,
): Promise<RetryAttempt> {
  try {
    const current = await stripe.invoices.retrieve(ctx.invoiceId);
    if (current.status !== "open" && current.status !== "uncollectible") {
      return { invoiceClosedStatus: current.status ?? "unknown" };
    }
    if (current.next_payment_attempt != null && !ctx.paymentMethodId)
      return { stripeRetrying: true };
    // The backstop for every path to a charge: an invoice paid by hand is never charged, whatever is on file.
    if (current.collection_method === "send_invoice") return { handPaid: true };
    if (await subscriptionHasEnded(stripe, current)) return { subscriptionEnded: true };
    if (await cardAttemptsUsedUp(stripe, current, ctx)) return { attemptLimit: true };
    const invoice = await stripe.invoices.pay(
      ctx.invoiceId,
      ctx.paymentMethodId ? { payment_method: ctx.paymentMethodId } : {},
      { idempotencyKey: retryIdempotencyKey(ctx.stepId) },
    );
    return { invoiceStatus: invoice.status ?? null };
  } catch (error) {
    return { threw: true, error };
  }
}

export interface RetryStepDeps {
  payInvoice: (env: Env, ctx: RetryStepContext) => Promise<RetryAttempt>;
  persistPatch: (
    env: Env,
    stepId: string,
    patch: Pick<StepStatePatch, "executedAt" | "result"> & { retryResult: string },
  ) => Promise<boolean>;
  reconcileRecovery: (env: Env, input: RetryReconciliationInput) => Promise<boolean>;
  /** Whether the card changed since the decline; asked only for a category whose retry needs it (expired). */
  checkCardChanged: (env: Env, ctx: RetryStepContext) => Promise<CardChangeVerdict>;
  recordDecline: (env: Env, ctx: RetryStepContext, reading: RetryDeclineReading) => Promise<void>;
  stopRecovery: (env: Env, ctx: RetryStepContext, now: Date) => Promise<void>;
}

async function defaultPayInvoice(env: Env, ctx: RetryStepContext): Promise<RetryAttempt> {
  const stripe = await reachConnection(env, ctx.connection);
  return payInvoiceWithClient(stripe, ctx);
}

async function defaultPersistPatch(
  env: Env,
  stepId: string,
  patch: Pick<StepStatePatch, "executedAt" | "result"> & { retryResult: string },
): Promise<boolean> {
  const db = getDb(env);
  const [result] = await db.batch([buildRetryStepPatch(db, stepId, patch)]);
  return changedRows(result) > 0;
}

async function defaultRecordDecline(
  env: Env,
  ctx: RetryStepContext,
  reading: RetryDeclineReading,
): Promise<void> {
  await executeMoneyWrite(env, {
    accountId: ctx.accountId,
    idempotencyKey: `retry-decline:${ctx.stepId}`,
    build: (db) =>
      buildDeclineRefreshBatch(db, {
        accountId: ctx.accountId,
        failedPaymentId: ctx.failedPaymentId,
        ...reading,
      }),
  });
}

async function defaultStopRecovery(env: Env, ctx: RetryStepContext, now: Date): Promise<void> {
  await executeMoneyWrite(env, {
    accountId: ctx.accountId,
    idempotencyKey: `retry-stop:${ctx.failedPaymentId}`,
    build: (db) =>
      buildStopRecoveryBatch(db, {
        accountId: ctx.accountId,
        failedPaymentId: ctx.failedPaymentId,
        now,
      }),
  });
}

/** A decline no retry can fix, which an earlier retry's decline may have made it. An expired card is not one
 *  (it is guarded on a changed card instead). */
function retryCannotHelp(declineCategory: string): boolean {
  return (
    !isRetryable(declineCategory as DeclineCategory) && !retryNeedsChangedCard(declineCategory)
  );
}

export interface RetryStepResult {
  action: "retry";
  executed: boolean;
  recovered: boolean;
  retryResult: string;
}

/** A failed retry resolves the step; only email sends have a backoff. */
export async function executeRetryStep(
  env: Env,
  ctx: RetryStepContext,
  deps: Partial<RetryStepDeps> = {},
): Promise<RetryStepResult> {
  const payInvoice = deps.payInvoice ?? defaultPayInvoice;
  const persistPatch = deps.persistPatch ?? defaultPersistPatch;
  const reconcileRecovery = deps.reconcileRecovery ?? reconcileRetryRecoveryReal;
  const checkChanged = deps.checkCardChanged ?? checkCardChanged;
  const recordDecline = deps.recordDecline ?? defaultRecordDecline;
  const stopRecovery = deps.stopRecovery ?? defaultStopRecovery;

  const now = new Date();
  const skip = async (skipped: RetryResult): Promise<RetryStepResult> => {
    const claimed = await persistPatch(env, ctx.stepId, {
      executedAt: now,
      result: skipped,
      retryResult: skipped,
    });
    return { action: "retry", executed: claimed, recovered: false, retryResult: skipped };
  };
  if (ctx.recoveryOff) return skip("retry_skipped_recovery_off");
  // "Never retry" (a network fee risk) and hard declines are about the declined card, so neither stops a card
  // the customer saved since.
  const cardIsDead =
    ctx.networkAdviceCode === "do_not_try_again"
      ? "retry_skipped_do_not_try_again"
      : retryCannotHelp(ctx.declineCategory)
        ? "retry_skipped_hard_decline"
        : null;
  if (cardIsDead && !ctx.paymentMethodId) return skip(cardIsDead);
  // An unchanged or unreadable card ends the step with no charge.
  if (cardIsDead || retryNeedsChangedCard(ctx.declineCategory)) {
    const verdict = await checkChanged(env, ctx);
    if (verdict !== "changed") {
      return skip(
        verdict === "unchanged" ? "retry_skipped_card_unchanged" : "retry_skipped_unverified",
      );
    }
  }
  const attempt = await payInvoice(env, ctx);
  // Another run is charging this step under the same idempotency key; its outcome is the step's.
  if (attempt.threw && isIdempotencyConflict(attempt.error)) {
    return { action: "retry", executed: false, recovered: false, retryResult: "retry_in_progress" };
  }
  if (attempt.stripeRetrying) return skip("retry_skipped_stripe_retrying");
  if (attempt.handPaid) return skip("retry_skipped_hand_paid");
  if (attempt.attemptLimit) return skip("retry_skipped_attempt_limit");
  if (attempt.subscriptionEnded) {
    const result = await skip("retry_skipped_subscription_ended");
    if (result.executed) await stopRecovery(env, ctx, now);
    return result;
  }
  if (attempt.invoiceClosedStatus !== undefined) {
    const result = await skip("retry_skipped_invoice_closed");
    // A void invoice can never be paid, so recovery ends. A paid one is left to invoice.payment_succeeded.
    if (result.executed && attempt.invoiceClosedStatus === "void")
      await stopRecovery(env, ctx, now);
    return result;
  }
  const decision = decideRetryStep(attempt, now);
  // The retry's own decline is stored before the step is marked, so a failed write leaves the step pending
  // and the rerun replays the same Stripe response under the idempotency key.
  const reading = attempt.threw ? readRetryDecline(attempt.error) : null;
  if (reading) await recordDecline(env, ctx, reading);
  // The claim: zero rows means another run executed this step first and owns reconciliation and Slack.
  if (!(await persistPatch(env, ctx.stepId, decision.patch))) {
    console.error("retry step already executed by another run:", ctx.stepId);
    return {
      action: "retry",
      executed: false,
      recovered: false,
      retryResult: decision.retryResult,
    };
  }
  if (decision.recovered) {
    await reconcileRecovery(env, {
      accountId: ctx.accountId,
      failedPaymentId: ctx.failedPaymentId,
      stepId: ctx.stepId,
      recoveredAt: now,
    });
    // After reconciliation, so a Slack outage cannot cost a recorded recovery.
    await notifySlack(env, ctx, { type: "payment_recovered", stepType: "retry" });
  }
  return {
    action: "retry",
    executed: true,
    recovered: decision.recovered,
    retryResult: decision.retryResult,
  };
}
