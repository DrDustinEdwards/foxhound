// Read-side lookups for the connected-account webhook. None writes money.

import { and, asc, between, desc, eq, inArray, isNotNull, isNull, or, type SQL } from "drizzle-orm";
import {
  customerContext,
  disputes,
  emailSends,
  getDb,
  failedPayments,
  recoverySteps,
  stripeConnections,
  winBackSequences,
} from "~/db";
import {
  LIVE_FAILED_PAYMENT_STATUSES,
  MINUTE_MS,
  RECOVERABLE_FAILED_PAYMENT_STATUSES,
  WINBACK_PRIORITY_ACTION,
  WINBACK_UNFLAGGED_STEP1_HOURS,
} from "~/lib/constants";
import { readWinbackSequenceId } from "~/lib/recovery/winback-metadata";
import {
  reactivateWinbackSequence,
  WINBACK_REACTIVATABLE_STATUSES,
} from "~/lib/recovery/winback-reactivation.server";
import { retryIdempotencyKey } from "~/lib/engine/retry-step";
import { findAttributionSignals, resolveAttribution } from "~/lib/recovery/attribution";
import {
  RESEND_STEP_TYPE,
  TEMPLATE_LABEL_RESEND,
} from "~/lib/recovery/manual-action-batches.server";
import { isRetryStep } from "~/lib/recovery/schedule";
import type { SentEmailFacts } from "~/lib/disputes/evidence";
import { activeStripeAccountWhere } from "~/lib/stripe/connections.server";
import { invoiceIdOfPaymentIntent } from "~/lib/stripe/invoice-charge";
import { connectedStripeFor, requireConnectedStripe } from "./connected-reads";
import { findOneTimeByPaymentIntent } from "./one-time-lookups";

/**
 * LIVE ROWS ONLY, IN THE EVENT'S MODE. This is the ONE reader that routes money: the row it returns decides whose
 * ledger everything for this Stripe account lands on.
 */
export async function resolveConnection(
  env: Env,
  connectedAccountId: string,
  livemode: boolean,
): Promise<{ accountId: string; connectionId: string } | null> {
  const rows = await getDb(env)
    .select({ accountId: stripeConnections.accountId, connectionId: stripeConnections.id })
    .from(stripeConnections)
    .where(activeStripeAccountWhere(connectedAccountId, livemode))
    .limit(1);
  return rows[0] ?? null;
}

/** The caller already found no live one. */
export async function hasDisconnectedConnection(
  env: Env,
  connectedAccountId: string,
  livemode: boolean,
): Promise<boolean> {
  const rows = await getDb(env)
    .select({ id: stripeConnections.id })
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.stripeUserId, connectedAccountId),
        eq(stripeConnections.livemode, livemode),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * The per-invoice intake dedupe. Narrower than findRecoverableFailedPayment: a new failure on an exhausted invoice
 * starts a FRESH sequence. Live, not just active, so a second failure promotes the stripe_retrying row.
 */
export async function findActiveFailedPayment(
  env: Env,
  accountId: string,
  invoiceId: string,
): Promise<{
  id: string;
  status: string;
  declineCategory: string;
  networkAdviceCode: string | null;
} | null> {
  const rows = await getDb(env)
    .select({
      id: failedPayments.id,
      status: failedPayments.status,
      declineCategory: failedPayments.declineCategory,
      networkAdviceCode: failedPayments.networkAdviceCode,
    })
    .from(failedPayments)
    .where(
      and(
        eq(failedPayments.accountId, accountId),
        eq(failedPayments.stripeInvoiceId, invoiceId),
        inArray(failedPayments.status, LIVE_FAILED_PAYMENT_STATUSES),
      ),
    )
    .orderBy(desc(failedPayments.detectedAt))
    .limit(1);
  return rows[0] ?? null;
}

/** How far a charge's failure event can be from the step that made the charge. */
const OWN_CHARGE_EVENT_MS = 10 * MINUTE_MS;

/** Whether an invoice's payment failing at `at` is Foxhound's own charge of a newly saved card. The event
 *  can arrive before the step is marked, so one still pending counts. */
export async function isNewCardDecline(
  env: Env,
  accountId: string,
  invoiceId: string,
  at: Date,
): Promise<boolean> {
  const rows = await getDb(env)
    .select({ id: recoverySteps.id })
    .from(recoverySteps)
    .innerJoin(failedPayments, eq(failedPayments.id, recoverySteps.failedPaymentId))
    .where(
      and(
        eq(failedPayments.accountId, accountId),
        eq(failedPayments.stripeInvoiceId, invoiceId),
        isNotNull(recoverySteps.paymentMethodId),
        or(
          isNull(recoverySteps.executedAt),
          between(
            recoverySteps.executedAt,
            new Date(at.getTime() - OWN_CHARGE_EVENT_MS),
            new Date(at.getTime() + OWN_CHARGE_EVENT_MS),
          ),
        ),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

function failedPaymentIds(env: Env, accountId: string, ...conditions: SQL[]) {
  return getDb(env)
    .select({ id: failedPayments.id })
    .from(failedPayments)
    .where(and(eq(failedPayments.accountId, accountId), ...conditions));
}

/** Active OR failed_unrecovered: a customer paying after the cadence ran out is a real recovery. */
export async function findRecoverableFailedPayment(
  env: Env,
  accountId: string,
  invoiceId: string,
): Promise<string | null> {
  const rows = await failedPaymentIds(
    env,
    accountId,
    eq(failedPayments.stripeInvoiceId, invoiceId),
    inArray(failedPayments.status, [...RECOVERABLE_FAILED_PAYMENT_STATUSES]),
  )
    .orderBy(desc(failedPayments.detectedAt))
    .limit(1);
  return rows[0]?.id ?? null;
}

/** Undefined leaves the schedule's default. */
export async function resolveWinbackStep1Offset(
  env: Env,
  accountId: string,
  stripeCustomerId: string,
): Promise<number | undefined> {
  try {
    const [ctx] = await getDb(env)
      .select({ healthFactors: customerContext.healthFactors })
      .from(customerContext)
      .where(
        and(
          eq(customerContext.accountId, accountId),
          eq(customerContext.stripeCustomerId, stripeCustomerId),
        ),
      )
      .limit(1);
    const recommendation = (ctx?.healthFactors as { recommended_action?: string } | null)
      ?.recommended_action;
    return recommendation === WINBACK_PRIORITY_ACTION ? undefined : WINBACK_UNFLAGGED_STEP1_HOURS;
  } catch {
    // Fail open: never a silently different cadence.
    return undefined;
  }
}

export async function findWinbackSequence(
  env: Env,
  accountId: string,
  stripeSubscriptionId: string,
): Promise<string | null> {
  const rows = await getDb(env)
    .select({ id: winBackSequences.id })
    .from(winBackSequences)
    .where(
      and(
        eq(winBackSequences.accountId, accountId),
        eq(winBackSequences.stripeSubscriptionId, stripeSubscriptionId),
      ),
    )
    .limit(1);
  return rows[0]?.id ?? null;
}

/** THROWS on any transient failure, or a refunded recovery would still be billed. */
async function resolveInvoiceIdForPaymentIntent(
  env: Env,
  connectionId: string,
  paymentIntentId: string,
): Promise<string | null> {
  return invoiceIdOfPaymentIntent(await requireConnectedStripe(env, connectionId), paymentIntentId);
}

/** Not filtered by status: a 'recovered' row is the one that must be stamped. */
export async function resolveRefundedFailedPayment(
  env: Env,
  accountId: string,
  connectionId: string,
  paymentIntentId: string,
): Promise<string | null> {
  // A one-time payment is found by the PaymentIntent itself: there is no invoice to go through.
  const oneTime = await findOneTimeByPaymentIntent(env, accountId, paymentIntentId);
  if (oneTime) return oneTime.id;
  const invoiceId = await resolveInvoiceIdForPaymentIntent(env, connectionId, paymentIntentId);
  if (!invoiceId) return null;
  const rows = await failedPaymentIds(env, accountId, eq(failedPayments.stripeInvoiceId, invoiceId))
    .orderBy(desc(failedPayments.detectedAt))
    .limit(1);
  return rows[0]?.id ?? null;
}

export interface DisputedRecoveryLink {
  failedPayment: {
    id: string;
    stripeCustomerId: string;
    customerEmail: string;
    customerName: string | null;
    planName: string | null;
    subscriptionStart: Date | null;
  };
  /** Only what the send log records as sent: a step can read email_sent when the address was suppressed. */
  emails: SentEmailFacts[];
}

/** A dispute that skipped this link would stay billable. */
export async function resolveDisputedRecovery(
  env: Env,
  accountId: string,
  connectionId: string,
  paymentIntentId: string | null,
): Promise<DisputedRecoveryLink | null> {
  if (!paymentIntentId) return null;
  const db = getDb(env);
  // A one-time payment has no invoice.
  const oneTime = await findOneTimeByPaymentIntent(env, accountId, paymentIntentId);
  const invoiceId = oneTime
    ? null
    : await resolveInvoiceIdForPaymentIntent(env, connectionId, paymentIntentId);
  const match = oneTime
    ? eq(failedPayments.id, oneTime.id)
    : invoiceId
      ? eq(failedPayments.stripeInvoiceId, invoiceId)
      : null;
  if (!match) return null;

  const [failedPayment] = await db
    .select({
      id: failedPayments.id,
      stripeCustomerId: failedPayments.stripeCustomerId,
      customerEmail: failedPayments.customerEmail,
      customerName: failedPayments.customerName,
      planName: failedPayments.planName,
      subscriptionStart: failedPayments.subscriptionStart,
    })
    .from(failedPayments)
    .where(and(eq(failedPayments.accountId, accountId), match))
    .orderBy(desc(failedPayments.detectedAt))
    .limit(1);
  if (!failedPayment) return null;

  const sends = await db
    .select({
      template: emailSends.template,
      stepType: recoverySteps.stepType,
      sentAt: emailSends.sentAt,
      openedAt: recoverySteps.openedAt,
      clickedAt: recoverySteps.clickedAt,
      clickSuspectReason: recoverySteps.clickSuspectReason,
    })
    .from(emailSends)
    .innerJoin(recoverySteps, eq(recoverySteps.id, emailSends.recoveryStepId))
    .where(and(eq(recoverySteps.failedPaymentId, failedPayment.id), eq(emailSends.status, "sent")))
    .orderBy(asc(emailSends.sentAt));
  const emails = sends.flatMap(({ template, sentAt, ...send }) => {
    if (!sentAt) return [];
    // A resend is logged against the step it repeats, whose opens and clicks are the first email's.
    return template === TEMPLATE_LABEL_RESEND
      ? {
          stepType: RESEND_STEP_TYPE,
          sentAt,
          openedAt: null,
          clickedAt: null,
          clickSuspectReason: null,
        }
      : { ...send, sentAt };
  });

  return { failedPayment, emails };
}

/** Only a win Foxhound submitted (submittedAt) snapshots a fee. */
export async function findDisputeByStripeId(
  env: Env,
  accountId: string,
  stripeDisputeId: string,
): Promise<{
  id: string;
  amountCents: number;
  currency: string;
  state: string;
  submittedAt: Date | null;
} | null> {
  const rows = await getDb(env)
    .select({
      id: disputes.id,
      amountCents: disputes.amountCents,
      currency: disputes.currency,
      state: disputes.state,
      submittedAt: disputes.submittedAt,
    })
    .from(disputes)
    .where(and(eq(disputes.accountId, accountId), eq(disputes.stripeDisputeId, stripeDisputeId)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Recovery attribution from a failed payment's executed steps, in the precedence of app/lib/recovery/attribution.ts.
 * `requestKey` is the idempotency key of the API request Stripe says caused the payment: one of this payment's retry
 * steps' own key proves that retry charged it, even when the worker died before marking the step.
 */
export async function resolveRecoveryAttribution(
  env: Env,
  failedPaymentId: string,
  recoveredAt: Date,
  requestKey: string | null = null,
) {
  const db = getDb(env);
  // Unordered on purpose: the precedence lives in findAttributionSignals alone.
  const steps = await db
    .select({
      id: recoverySteps.id,
      stepType: recoverySteps.stepType,
      result: recoverySteps.result,
      clickedAt: recoverySteps.clickedAt,
      executedAt: recoverySteps.executedAt,
      clickSuspectReason: recoverySteps.clickSuspectReason,
    })
    .from(recoverySteps)
    .where(eq(recoverySteps.failedPaymentId, failedPaymentId));

  const signals = findAttributionSignals(steps, recoveredAt);
  const charged =
    requestKey &&
    steps.find((s) => isRetryStep(s.stepType) && retryIdempotencyKey(s.id) === requestKey);
  if (charged) signals.succeededRetryStepId = charged.id;
  const attribution = resolveAttribution(signals);
  const recoveredByStepId =
    signals.succeededRetryStepId ?? signals.cardUpdateRef ?? signals.clickedEngagementId ?? null;
  const recoveryMethod =
    attribution.kind === "email_engaged"
      ? "email"
      : attribution.kind === "foxhound_retry" || attribution.kind === "card_update"
        ? attribution.kind
        : "stripe_baseline";
  return { attribution, recoveredByStepId, recoveryMethod };
}

/** Best effort: a Stripe failure must not fail a webhook a real recovery may depend on. */
export async function tryWinbackReactivationFromInvoice(
  env: Env,
  input: {
    accountId: string;
    connectionId: string;
    customerId: string | null;
    subscriptionId: string | null;
    now: Date;
  },
): Promise<void> {
  if (!input.customerId || !input.subscriptionId) return;
  // A cost guard, not the match: no Stripe read without a sequence to reactivate.
  const candidates = await getDb(env)
    .select({ id: winBackSequences.id })
    .from(winBackSequences)
    .where(
      and(
        eq(winBackSequences.accountId, input.accountId),
        eq(winBackSequences.stripeCustomerId, input.customerId),
        inArray(winBackSequences.status, WINBACK_REACTIVATABLE_STATUSES),
      ),
    )
    .limit(1);
  if (candidates.length === 0) return;

  let sequenceId: string | null = null;
  try {
    const stripe = await connectedStripeFor(env, input.connectionId);
    if (!stripe) return;
    const subscription = await stripe.subscriptions.retrieve(input.subscriptionId);
    sequenceId = readWinbackSequenceId(subscription.metadata);
  } catch {
    // Never log the error object: it can carry request context.
    return;
  }
  if (!sequenceId) return;

  await reactivateWinbackSequence(env, {
    accountId: input.accountId,
    sequenceId,
    now: input.now,
  });
}
