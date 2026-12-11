import { and, eq } from "drizzle-orm";

import { expiringCardAlerts, failedPayments, getDb, winBackSequences } from "~/db";
import { listActiveConnections } from "~/lib/stripe/connections.server";
import { type ConnectionCredential, reachConnection } from "~/lib/stripe/connection-client";

// What a /p/:token link points at: the failed payment, the expiring-card alert or the win-back sequence, each
// with the connection its Stripe calls go through (app/routes/utility/card-update.tsx).

export interface ConnectionCandidate extends ConnectionCredential {
  id: string;
}

/** Resolve which stripe_connections row a failed payment's card-update flow should use. An account can have more than one active connection (connect-callback.ts inserts a new row with isPrimary:true whenever a DIFFERENT stripeUserId connects), and picking an arbitrary one risked calling Stripe with a customerId that belongs to a DIFFERENT connected account. Prefers the connection the failed payment was recorded against (failed_payments.stripe_connection_id, set at intake, webhooks/batches.ts buildIntakeBatch); falls back to the single active connection only for older rows recorded before that column was populated, and never guesses among multiple. */
export function resolveConnectionForFailedPayment(
  candidates: ConnectionCandidate[],
  stripeConnectionId: string | null,
): ConnectionCandidate | null {
  if (stripeConnectionId) {
    return candidates.find((c) => c.id === stripeConnectionId) ?? null;
  }
  return candidates.length === 1 ? candidates[0] : null;
}

export interface CardUpdateTarget {
  accountId: string;
  /** The link's own row: the failed payment, or the alert. A Checkout session
   *  carries it, so the return leg accepts only a session made for this link. */
  linkRef: string;
  /** Present in recovery mode only; alert mode records no attribution signal. */
  failedPaymentId: string | null;
  stripeCustomerId: string;
  /** Recovery mode may pin the subscription; an alert has none, and
   *  finalizeCardUpdateSession already updates the CUSTOMER default either way. */
  subscriptionId: string | null;
  /** The failed invoice, so a payment recorded before its subscription was
   *  stored can still find the subscription at finalize time. */
  invoiceId?: string | null;
  connection: ConnectionCandidate | null;
  resolved: boolean;
  /** The failed payment was paid. Absent for an alert, which has no payment. */
  recovered?: boolean;
  amountCents?: number;
  currency?: string;
  /** failed_payments.kind: what failed, and so which page the customer pays on. */
  kind?: string;
  /** The customer's email on the failed payment, which may prefill a Payment Link. Empty for a guest with none. */
  customerEmail?: string;
}

/** ALERT MODE's target. The alert row carries the customer and the connection the scan found it on, so nothing here depends on a failed payment existing. A soft-deleted alert resolves to nothing and the page renders "invalid", rather than inviting a customer to update a card against a withdrawn warning. */
async function loadAlertTarget(
  env: Env,
  alertId: string,
  accountId: string,
): Promise<CardUpdateTarget | null> {
  const db = getDb(env);
  const [alertRows, connectionRows] = await Promise.all([
    db
      .select({
        id: expiringCardAlerts.id,
        stripeCustomerId: expiringCardAlerts.stripeCustomerId,
        stripeConnectionId: expiringCardAlerts.stripeConnectionId,
        deletedAt: expiringCardAlerts.deletedAt,
      })
      .from(expiringCardAlerts)
      .where(and(eq(expiringCardAlerts.id, alertId), eq(expiringCardAlerts.accountId, accountId)))
      .limit(1),
    listActiveConnections(db, accountId),
  ]);
  const alert = alertRows[0];
  if (!alert || alert.deletedAt) return null;
  return {
    accountId,
    linkRef: alert.id,
    failedPaymentId: null,
    stripeCustomerId: alert.stripeCustomerId,
    subscriptionId: null,
    connection: resolveConnectionForFailedPayment(connectionRows, alert.stripeConnectionId),
    resolved: false,
  };
}

/** What resubscribe mode resolves to. Deliberately NOT a CardUpdateTarget: there is no failed payment, no amount and no card to collect. */
interface ResubscribeTarget {
  sequenceId: string;
  stripeCustomerId: string;
  stripeSubscriptionId: string;
  planName: string | null;
  status: string;
  connection: ConnectionCandidate | null;
}

/** RESUBSCRIBE MODE's target, read off `win_back_sequences`. The sequence carries the canceled subscription id, which is what the price is re-read from at click time: neither side stores a price id. */
export async function loadResubscribeTarget(
  env: Env,
  sequenceId: string,
  accountId: string,
): Promise<ResubscribeTarget | null> {
  const db = getDb(env);
  const [sequenceRows, connectionRows] = await Promise.all([
    db
      .select({
        id: winBackSequences.id,
        stripeCustomerId: winBackSequences.stripeCustomerId,
        stripeSubscriptionId: winBackSequences.stripeSubscriptionId,
        planName: winBackSequences.planName,
        status: winBackSequences.status,
        stripeConnectionId: winBackSequences.stripeConnectionId,
      })
      .from(winBackSequences)
      .where(and(eq(winBackSequences.id, sequenceId), eq(winBackSequences.accountId, accountId)))
      .limit(1),
    listActiveConnections(db, accountId),
  ]);
  const sequence = sequenceRows[0];
  if (!sequence) return null;
  return {
    sequenceId: sequence.id,
    stripeCustomerId: sequence.stripeCustomerId,
    stripeSubscriptionId: sequence.stripeSubscriptionId,
    planName: sequence.planName,
    status: sequence.status,
    connection: resolveConnectionForFailedPayment(connectionRows, sequence.stripeConnectionId),
  };
}

async function loadTarget(env: Env, failedPaymentId: string, accountId: string) {
  const db = getDb(env);
  const [failedPaymentRows, connectionRows] = await Promise.all([
    db
      .select({
        id: failedPayments.id,
        status: failedPayments.status,
        stripeCustomerId: failedPayments.stripeCustomerId,
        subscriptionId: failedPayments.subscriptionId,
        stripeInvoiceId: failedPayments.stripeInvoiceId,
        amountCents: failedPayments.amountCents,
        currency: failedPayments.currency,
        kind: failedPayments.kind,
        customerEmail: failedPayments.customerEmail,
        stripeConnectionId: failedPayments.stripeConnectionId,
      })
      .from(failedPayments)
      .where(and(eq(failedPayments.id, failedPaymentId), eq(failedPayments.accountId, accountId)))
      .limit(1),
    listActiveConnections(db, accountId),
  ]);
  const failedPayment = failedPaymentRows[0] ?? null;
  const connection = failedPayment
    ? resolveConnectionForFailedPayment(connectionRows, failedPayment.stripeConnectionId)
    : null;
  return { failedPayment, connection };
}

/** Dispatch on which id the token carries. A token with NEITHER resolves to null and the page renders "invalid", so the optional `failedPaymentId` can never become a way to reach a live Checkout session with no target. */
export async function resolveTarget(
  env: Env,
  payload: { failedPaymentId?: string; expiringCardAlertId?: string; accountId: string },
): Promise<CardUpdateTarget | null> {
  if (payload.failedPaymentId) {
    const { failedPayment, connection } = await loadTarget(
      env,
      payload.failedPaymentId,
      payload.accountId,
    );
    if (!failedPayment) return null;
    return {
      accountId: payload.accountId,
      linkRef: failedPayment.id,
      failedPaymentId: failedPayment.id,
      stripeCustomerId: failedPayment.stripeCustomerId,
      subscriptionId: failedPayment.subscriptionId,
      invoiceId: failedPayment.stripeInvoiceId,
      connection,
      resolved: failedPayment.status !== "active",
      recovered: failedPayment.status === "recovered",
      amountCents: failedPayment.amountCents,
      currency: failedPayment.currency,
      kind: failedPayment.kind,
      customerEmail: failedPayment.customerEmail,
    };
  }
  if (payload.expiringCardAlertId) {
    return loadAlertTarget(env, payload.expiringCardAlertId, payload.accountId);
  }
  return null;
}

/**
 * Stripe's own page for paying an invoice the customer pays by hand, or null when the invoice is no longer open,
 * has no page, or Stripe cannot be read. The customer pays there with any method the merchant accepts; no card is
 * collected or stored by Foxhound, and invoice.payment_succeeded records the recovery.
 */
export async function hostedInvoiceUrl(
  env: Env,
  connection: ConnectionCandidate,
  invoiceId: string,
): Promise<string | null> {
  try {
    const stripe = await reachConnection(env, connection);
    const invoice = await stripe.invoices.retrieve(invoiceId);
    return invoice.status === "open" && invoice.hosted_invoice_url
      ? invoice.hosted_invoice_url
      : null;
  } catch {
    // Never log the error object: it can carry request/token context.
    return null;
  }
}
