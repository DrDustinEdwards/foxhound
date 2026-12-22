// Read-side lookups for the connected-account webhook processor (process.ts). None of them writes money.

import { and, between, desc, eq, gte, inArray, isNotNull, isNull, or, type SQL } from "drizzle-orm";
import {
  customerContext,
  disputes,
  getDb,
  failedPayments,
  recoverySteps,
  stripeConnections,
  winBackSequences,
} from "~/db";
import {
  FAILED_PAYMENT_STATUS_CANCELLED,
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
import { findAttributionSignals, resolveAttribution } from "~/lib/recovery/attribution";
import type { RecoveryStepFacts } from "~/lib/disputes/evidence";
import { activeStripeAccountWhere } from "~/lib/stripe/connections.server";
import { asId } from "~/lib/stripe/ids";
import { connectedStripeFor, requireConnectedStripe } from "./connected-reads";
import { findOneTimeByPaymentIntent } from "./one-time-lookups";

/**
 * Map a connected Stripe account id to our account id AND the stripe_connections row it resolved through (an account
 * can have several, and intake records which one a payment belongs to). LIVE ROWS ONLY, IN THE EVENT'S MODE: a
 * test-mode event never reaches a live connection. This is the ONE reader that routes money: the row it returns decides
 * whose ledger everything for this Stripe account lands on.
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

/** True when this Stripe account has a DISCONNECTED connection here (the caller already found no live one). */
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
 * The current LIVE failed_payment for an invoice, if any: the per-invoice intake dedupe (Stripe emits one
 * payment_failed per collection attempt; only the first spawns a sequence). Narrower than findRecoverableFailedPayment:
 * a new failure on an invoice whose sequence exhausted starts a FRESH one. Live, not just active, so a second failure
 * finds the stripe_retrying row and promotes it instead of creating a duplicate.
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

/** A query for the ids of one account's failed_payments rows matching every condition. */
function failedPaymentIds(env: Env, accountId: string, ...conditions: SQL[]) {
  return getDb(env)
    .select({ id: failedPayments.id })
    .from(failedPayments)
    .where(and(eq(failedPayments.accountId, accountId), ...conditions));
}

/** The failed_payment a successful invoice payment is recorded against: still active, OR already failed_unrecovered (a customer paying after the cadence ran out is a real recovery). */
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

// The churn questions below (was this cancellation involuntary, was it chased a moment ago) are asked of the
// SUBSCRIPTION that ended: a customer's other subscriptions, invoices and one-time payments go on as they were.

export async function listActiveFailedPaymentIds(
  env: Env,
  accountId: string,
  subscriptionId: string,
): Promise<string[]> {
  const rows = await failedPaymentIds(
    env,
    accountId,
    eq(failedPayments.subscriptionId, subscriptionId),
    inArray(failedPayments.status, LIVE_FAILED_PAYMENT_STATUSES),
  );
  return rows.map((r) => r.id);
}

/** The Intelligence gate's step-1 offset; undefined leaves the schedule's own default in place. */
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
    // Fail open: the default schedule, never a silently different cadence.
    return undefined;
  }
}

export async function hasRecentlyResolvedFailedPayment(
  env: Env,
  accountId: string,
  subscriptionId: string,
  cutoffMs: number,
): Promise<boolean> {
  const rows = await failedPaymentIds(
    env,
    accountId,
    eq(failedPayments.subscriptionId, subscriptionId),
    inArray(failedPayments.status, [FAILED_PAYMENT_STATUS_CANCELLED, "recovered"]),
    gte(failedPayments.resolvedAt, new Date(cutoffMs)),
  ).limit(1);
  return rows.length > 0;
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

/**
 * The connected-account invoice a payment_intent belongs to. NOT invoices.search, which is eventually consistent: an
 * empty result could not tell "not ours" from "not indexed yet", and a refund on our own recovery would go on to be
 * billed. THROWS on any transient failure.
 */
async function resolveInvoiceIdForPaymentIntent(
  env: Env,
  connectionId: string,
  paymentIntentId: string,
): Promise<string | null> {
  const stripe = await requireConnectedStripe(env, connectionId);
  const results = await stripe.invoicePayments.list({
    payment: { type: "payment_intent", payment_intent: paymentIntentId },
    limit: 1,
  });
  return asId(results.data[0]?.invoice);
}

/** The failed_payments row a refunded charge belongs to, or null for a payment Foxhound never took in. Not filtered by status: the row is 'recovered' by then, the case that must be stamped. */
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
    detectedAt: Date;
  };
  steps: RecoveryStepFacts[];
}

/** The recovery a disputed charge belongs to, if any, with its steps for the evidence: a dispute that skipped the link would stay billable. */
export async function resolveDisputedRecovery(
  env: Env,
  accountId: string,
  connectionId: string,
  paymentIntentId: string | null,
): Promise<DisputedRecoveryLink | null> {
  if (!paymentIntentId) return null;
  const db = getDb(env);
  // A one-time payment is found by the PaymentIntent itself; anything else through its invoice.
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
      detectedAt: failedPayments.detectedAt,
    })
    .from(failedPayments)
    .where(and(eq(failedPayments.accountId, accountId), match))
    .orderBy(desc(failedPayments.detectedAt))
    .limit(1);
  if (!failedPayment) return null;

  const steps = await db
    .select({
      stepType: recoverySteps.stepType,
      executedAt: recoverySteps.executedAt,
      openedAt: recoverySteps.openedAt,
      clickedAt: recoverySteps.clickedAt,
      clickSuspectReason: recoverySteps.clickSuspectReason,
    })
    .from(recoverySteps)
    .where(eq(recoverySteps.failedPaymentId, failedPayment.id));

  return { failedPayment, steps };
}

/** A dispute by its Stripe dispute id; submittedAt tells resolution whether Foxhound submitted it (only a submitted win snapshots a fee). */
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

/** Recovery attribution from a failed payment's executed steps, in the precedence of app/lib/recovery/attribution.ts. */
export async function resolveRecoveryAttribution(
  env: Env,
  failedPaymentId: string,
  recoveredAt: Date,
) {
  const db = getDb(env);
  // Deliberately unordered: the precedence lives in findAttributionSignals alone.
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

/** The invoice-side reactivation attempt. Best effort: a Stripe failure must not fail the webhook a real recovery may depend on. */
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
  // A cost guard, never the match (that is the subscription's own metadata): no Stripe read without a sequence to reactivate.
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
