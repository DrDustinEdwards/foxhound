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
  /** Logged with the run, so a give_up names its branch. */
  reason: string;
}

export interface FeeRetryInput {
  /** The LIVE Stripe invoice status, not ours, which may be stale. */
  invoiceStatus: string;
  attemptCount: number;
  invoiceCreatedMs: number;
  nowMs: number;
}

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

/** Our status for a Stripe status that is settled, or null. */
export function billingStatusForSettledStripeStatus(stripeStatus: string): string | null {
  return STRIPE_SETTLED_STATUSES.includes(stripeStatus) ? stripeStatus : null;
}
