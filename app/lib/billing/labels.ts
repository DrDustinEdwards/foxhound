import type { BillingLineItemType } from "~/lib/constants";
import type { Tone } from "~/lib/recovery/labels";

// Human-readable labels and status tone for the billing evidence ledger. Pure.

export const BILLING_LINE_ITEM_TYPE_LABELS: Record<BillingLineItemType, string> = {
  recovery_fee: "Recovery fee",
  dispute_fee: "Dispute fee",
  subscription: "Subscription",
  adjustment: "Adjustment",
  credit: "Credit",
};

export const BILLING_INVOICE_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  finalized: "Finalized",
  paid: "Paid",
  payment_failed: "Payment failed",
  uncollectible: "Uncollectible",
  void: "Void",
  // Written by the charge retry sweep when it stops chasing an invoice.
  gave_up: "Not collected",
};

/** Statuses that mean the invoice will never be collected. */
const FAILED_INVOICE_STATUSES = new Set(["payment_failed", "void", "uncollectible", "gave_up"]);

export function billingInvoiceStatusTone(status: string): Tone {
  if (status === "paid") return "success";
  if (FAILED_INVOICE_STATUSES.has(status)) return "failure";
  return "neutral";
}
