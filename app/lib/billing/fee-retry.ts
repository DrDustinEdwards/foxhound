import {
  DAY_MS,
  FEE_INVOICE_MAX_RETRY_AGE_DAYS,
  FEE_INVOICE_MAX_RETRY_ATTEMPTS,
} from "~/lib/constants";

import { STRIPE_SETTLED_STATUSES } from "./stripe-invoice";

// The retry decision for a fee invoice whose charge never landed. runAccountBilling commits the ledger
// first and charges after, and the invoice's idempotency key stops the next run re-billing the period,
// so only this retry collects it.

type FeeRetryAction = "pay" | "sync_paid" | "give_up";

export interface FeeRetryDecision {
  action: FeeRetryAction;
  /**
   * Stable machine-readable reason, logged with the run so a give_up is
   * attributable to a specific branch rather than "it stopped".
   */
  reason: string;
}

export interface FeeRetryInput {
  /**
   * The LIVE Stripe invoice status, not our billing_invoices.status. The
   * decision has to be made against what Stripe currently believes, which is
   * also how a locally-stale row gets corrected (see sync_paid).
   */
  invoiceStatus: string;
  attemptCount: number;
  /** When the Stripe invoice was created, in ms. */
  invoiceCreatedMs: number;
  nowMs: number;
}

/**
 * Decide what to do with one unpaid fee invoice.
 *
 *   paid                  -> sync_paid  (Stripe collected; our row is stale)
 *   void | uncollectible  -> give_up    (terminal at Stripe, never re-charge)
 *   age  > FEE_INVOICE_MAX_RETRY_AGE_DAYS -> give_up
 *   attempts >= FEE_INVOICE_MAX_RETRY_ATTEMPTS -> give_up
 *   otherwise             -> pay
 */
export function decideFeeRetryAction(input: FeeRetryInput): FeeRetryDecision {
  const { invoiceStatus, attemptCount, invoiceCreatedMs, nowMs } = input;

  if (invoiceStatus === "paid") {
    return { action: "sync_paid", reason: "stripe_status_paid" };
  }
  if (invoiceStatus === "void" || invoiceStatus === "uncollectible") {
    return { action: "give_up", reason: `stripe_status_${invoiceStatus}` };
  }

  const ageDays = (nowMs - invoiceCreatedMs) / DAY_MS;
  if (ageDays > FEE_INVOICE_MAX_RETRY_AGE_DAYS) {
    return { action: "give_up", reason: "max_age_exceeded" };
  }
  if (attemptCount >= FEE_INVOICE_MAX_RETRY_ATTEMPTS) {
    return { action: "give_up", reason: "max_attempts_reached" };
  }

  return { action: "pay", reason: "retry" };
}

/**
 * Our billing_invoices.status for a Stripe status, when the sweep syncs a row
 * it found already settled. Only the settled states appear here; an invoice
 * still open keeps whatever status the retry path gives it.
 */
export function billingStatusForSettledStripeStatus(stripeStatus: string): string | null {
  return STRIPE_SETTLED_STATUSES.includes(stripeStatus) ? stripeStatus : null;
}
