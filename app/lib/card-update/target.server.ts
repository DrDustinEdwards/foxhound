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

// What a /p/:token link points at, each with the connection its Stripe calls go through.

export interface ConnectionCandidate extends ConnectionCredential {
  id: string;
}

/** A customer id belongs to one connection, so use the one the row was recorded against; a row older than that column
 *  falls back to the single active one, never guessing among several. */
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
  /** The failed payment or alert id. The Checkout session carries it, so the return leg accepts only this link's. */
  linkRef: string;
  /** Recovery mode only. */
  failedPaymentId: string | null;
  stripeCustomerId: string;
  subscriptionId: string | null;
  /** To find the subscription when it was not stored. */
  invoiceId?: string | null;
  connection: ConnectionCandidate | null;
  /** Whose payment this is, as their emails name them. */
  merchantName: string | null;
  /** What the failed payment was for (failed_payments.plan_name), when Stripe named it. */
  purchase?: string | null;
  resolved: boolean;
  /** Absent for an alert. */
  recovered?: boolean;
  amountCents?: number;
  currency?: string;
  /** failed_payments.kind: what failed, and so which page the customer pays on. */
  kind?: string;
  /** May prefill a Payment Link. Empty for a guest with none. */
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

/** A soft-deleted alert resolves to nothing, so no card is asked for against a withdrawn warning. */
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

/** The price is re-read at click time. */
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

/** A token with neither id resolves to null, so no Checkout session is made without a target. */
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
      // A sequence that ran out leaves the payment still owed, and its last link still works.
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
 * Stripe's page for a hand-paid invoice, or null when it is not open, has no page or Stripe cannot be read.
 * invoice.payment_succeeded records the recovery.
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
