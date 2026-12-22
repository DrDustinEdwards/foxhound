import { and, eq } from "drizzle-orm";

import {
  accounts,
  type Db,
  expiringCardAlerts,
  failedPayments,
  getDb,
  stripeConnections,
  winBackSequences,
} from "~/db";
import { FAILED_PAYMENT_STATUS_CANCELLED } from "~/lib/constants";
import { listActiveConnections, senderNameOrAccountName } from "~/lib/stripe/connections.server";
import { type ConnectionCredential, reachConnection } from "~/lib/stripe/connection-client";

// What a /p/:token link points at: the failed payment, the expiring-card alert or the win-back sequence, each
// with the connection its Stripe calls go through (app/routes/utility/card-update.tsx).

export interface ConnectionCandidate extends ConnectionCredential {
  id: string;
}

/** The connection a row's Stripe calls go through. An account can hold several, and a customer id belongs to one, so
 *  this is the connection the row was recorded against; only a row older than that column falls back to the single
 *  active connection, and never guesses among several. */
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
  /** Whose payment this is, as their emails name them. */
  merchantName: string | null;
  /** What the failed payment was for (failed_payments.plan_name), when Stripe named it. */
  purchase?: string | null;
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

async function withConnection<T extends { stripeConnectionId: string | null }>(
  env: Env,
  accountId: string,
  read: (db: Db) => Promise<T[]>,
): Promise<{ row: T; connection: ConnectionCandidate | null } | null> {
  const db = getDb(env);
  const [[row], connections] = await Promise.all([read(db), listActiveConnections(db, accountId)]);
  if (!row) return null;
  return {
    row,
    connection: resolveConnectionForFailedPayment(connections, row.stripeConnectionId),
  };
}

/** ALERT MODE's target, from the alert row alone. A soft-deleted alert resolves to nothing, so the page says
 *  "invalid" rather than asking for a card against a withdrawn warning. */
async function loadAlertTarget(
  env: Env,
  alertId: string,
  accountId: string,
): Promise<CardUpdateTarget | null> {
  const found = await withConnection(env, accountId, (db) =>
    db
      .select({
        id: expiringCardAlerts.id,
        stripeCustomerId: expiringCardAlerts.stripeCustomerId,
        stripeConnectionId: expiringCardAlerts.stripeConnectionId,
        merchantName: senderNameOrAccountName(stripeConnections.senderName, accounts.name),
        deletedAt: expiringCardAlerts.deletedAt,
      })
      .from(expiringCardAlerts)
      .innerJoin(accounts, eq(accounts.id, expiringCardAlerts.accountId))
      .leftJoin(stripeConnections, eq(stripeConnections.id, expiringCardAlerts.stripeConnectionId))
      .where(and(eq(expiringCardAlerts.id, alertId), eq(expiringCardAlerts.accountId, accountId)))
      .limit(1),
  );
  if (!found || found.row.deletedAt) return null;
  return {
    accountId,
    linkRef: found.row.id,
    failedPaymentId: null,
    stripeCustomerId: found.row.stripeCustomerId,
    subscriptionId: null,
    connection: found.connection,
    merchantName: found.row.merchantName,
    resolved: false,
  };
}

/** What resubscribe mode resolves to: no failed payment, no amount and no card to collect. */
interface ResubscribeTarget {
  sequenceId: string;
  stripeCustomerId: string;
  stripeSubscriptionId: string;
  planName: string | null;
  merchantName: string | null;
  status: string;
  /** The merchant's switch for win-back emails. Off, the links already sent stop working too. */
  enabled: boolean;
  connection: ConnectionCandidate | null;
}

/** RESUBSCRIBE MODE's target. The price is re-read at click time from the canceled subscription the sequence holds. */
export async function loadResubscribeTarget(
  env: Env,
  sequenceId: string,
  accountId: string,
): Promise<ResubscribeTarget | null> {
  const found = await withConnection(env, accountId, (db) =>
    db
      .select({
        id: winBackSequences.id,
        stripeCustomerId: winBackSequences.stripeCustomerId,
        stripeSubscriptionId: winBackSequences.stripeSubscriptionId,
        planName: winBackSequences.planName,
        status: winBackSequences.status,
        enabled: accounts.winbackNotificationsEnabled,
        stripeConnectionId: winBackSequences.stripeConnectionId,
        merchantName: senderNameOrAccountName(stripeConnections.senderName, accounts.name),
      })
      .from(winBackSequences)
      .innerJoin(accounts, eq(accounts.id, winBackSequences.accountId))
      .leftJoin(stripeConnections, eq(stripeConnections.id, winBackSequences.stripeConnectionId))
      .where(and(eq(winBackSequences.id, sequenceId), eq(winBackSequences.accountId, accountId)))
      .limit(1),
  );
  if (!found) return null;
  const { row: sequence, connection } = found;
  return {
    sequenceId: sequence.id,
    stripeCustomerId: sequence.stripeCustomerId,
    stripeSubscriptionId: sequence.stripeSubscriptionId,
    planName: sequence.planName,
    merchantName: sequence.merchantName,
    status: sequence.status,
    enabled: sequence.enabled !== false,
    connection,
  };
}

/** The token's target. A token with neither id resolves to null, so no token reaches a Checkout session with no
 *  target. */
export async function resolveTarget(
  env: Env,
  payload: { failedPaymentId?: string; expiringCardAlertId?: string; accountId: string },
): Promise<CardUpdateTarget | null> {
  const { failedPaymentId, accountId } = payload;
  if (failedPaymentId) {
    const found = await withConnection(env, accountId, (db) =>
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
          purchase: failedPayments.planName,
          customerEmail: failedPayments.customerEmail,
          stripeConnectionId: failedPayments.stripeConnectionId,
          merchantName: senderNameOrAccountName(stripeConnections.senderName, accounts.name),
        })
        .from(failedPayments)
        .innerJoin(accounts, eq(accounts.id, failedPayments.accountId))
        .leftJoin(stripeConnections, eq(stripeConnections.id, failedPayments.stripeConnectionId))
        .where(and(eq(failedPayments.id, failedPaymentId), eq(failedPayments.accountId, accountId)))
        .limit(1),
    );
    if (!found) return null;
    const { row: failedPayment, connection } = found;
    return {
      accountId,
      linkRef: failedPayment.id,
      failedPaymentId: failedPayment.id,
      stripeCustomerId: failedPayment.stripeCustomerId,
      subscriptionId: failedPayment.subscriptionId,
      invoiceId: failedPayment.stripeInvoiceId,
      connection,
      merchantName: failedPayment.merchantName,
      purchase: failedPayment.purchase,
      // Paid or stopped. A sequence that ran out leaves the payment still owed, and its last link still works.
      resolved: ["recovered", FAILED_PAYMENT_STATUS_CANCELLED].includes(failedPayment.status),
      recovered: failedPayment.status === "recovered",
      amountCents: failedPayment.amountCents,
      currency: failedPayment.currency,
      kind: failedPayment.kind,
      customerEmail: failedPayment.customerEmail,
    };
  }
  if (payload.expiringCardAlertId) {
    return loadAlertTarget(env, payload.expiringCardAlertId, accountId);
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
