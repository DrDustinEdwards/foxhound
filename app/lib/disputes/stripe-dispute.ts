import type Stripe from "stripe";

import { asId } from "~/lib/stripe/ids";
import { stripeDate } from "~/lib/stripe/time";

// The ONE mapping from a Stripe.Dispute object to the fields dispute intake
// writes, shared by the two callers that produce one.

/** Stripe dispute ids are prefixed `du_` (current) or `dp_` (older). */
export function isStripeDisputeId(value: string): boolean {
  return /^d[up]_[A-Za-z0-9_]+$/.test(value);
}

export interface DisputeIntakeFields {
  stripeDisputeId: string;
  chargeId: string;
  paymentIntentId: string | null;
  amountCents: number;
  currency: string;
  reason: string;
  status: string;
  evidenceDeadline: Date | null;
  createdAt: Date;
}

/**
 * The intake fields for a dispute, or null when it carries no charge to attach
 * to (the webhook parser's `no_charge` ignore, expressed as an absent result so
 * both callers must handle it).
 */
export function disputeIntakeFields(
  dispute: Stripe.Dispute,
  now: Date,
): DisputeIntakeFields | null {
  const chargeId = asId(dispute.charge);
  if (!chargeId) return null;
  if (!dispute.id) return null;
  return {
    stripeDisputeId: dispute.id,
    chargeId,
    paymentIntentId: asId(dispute.payment_intent),
    amountCents: dispute.amount ?? 0,
    currency: dispute.currency ?? "usd",
    reason: dispute.reason ?? "general",
    status: dispute.status ?? "needs_response",
    evidenceDeadline: stripeDate(dispute.evidence_details?.due_by),
    createdAt: stripeDate(dispute.created) ?? now,
  };
}

/** Stripe's evidence fields that hold text. The names are Stripe.DisputeUpdateParams.Evidence's. */
export const STRIPE_EVIDENCE_TEXT_FIELDS = [
  "access_activity_log",
  "billing_address",
  "cancellation_policy_disclosure",
  "cancellation_rebuttal",
  "customer_email_address",
  "customer_name",
  "customer_purchase_ip",
  "duplicate_charge_explanation",
  "duplicate_charge_id",
  "product_description",
  "refund_policy_disclosure",
  "refund_refusal_explanation",
  "service_date",
  "shipping_address",
  "shipping_carrier",
  "shipping_date",
  "shipping_tracking_number",
  "uncategorized_text",
] as const;

/** Stripe's evidence fields that hold the id of an uploaded file, and refuse anything else. */
export const STRIPE_EVIDENCE_FILE_FIELDS = [
  "cancellation_policy",
  "customer_communication",
  "customer_signature",
  "duplicate_charge_documentation",
  "receipt",
  "refund_policy",
  "service_documentation",
  "shipping_documentation",
  "uncategorized_file",
] as const;

export interface EvidenceField {
  fieldName: string;
  fieldValue: string;
}

/** The evidence a dispute already holds at Stripe, put there by the merchant's own system, by a person in the
 *  Dashboard or by Stripe. A file is its id. */
export function stagedEvidenceOf(dispute: Stripe.Dispute): EvidenceField[] {
  const evidence = dispute.evidence as Partial<Stripe.Dispute.Evidence> | undefined;
  return [...STRIPE_EVIDENCE_TEXT_FIELDS, ...STRIPE_EVIDENCE_FILE_FIELDS].flatMap((fieldName) => {
    const value = evidence?.[fieldName];
    const fieldValue = typeof value === "string" ? value : (value?.id ?? "");
    return fieldValue.trim() ? [{ fieldName, fieldValue }] : [];
  });
}

/** What charge.dispute.updated keeps current on the stored row. */
export interface DisputeLiveFields {
  stripeDisputeId: string;
  status: string;
  evidenceDeadline: Date | null;
  hasEvidence: boolean;
  submissionCount: number;
  amountCents: number;
  reason: string;
  stagedEvidence: EvidenceField[];
}

/**
 * The live fields of a dispute, with intake's fallbacks, or null with no id.
 */
export function disputeLiveFields(dispute: Stripe.Dispute): DisputeLiveFields | null {
  if (!dispute.id) return null;
  return {
    stripeDisputeId: dispute.id,
    status: dispute.status ?? "needs_response",
    evidenceDeadline: stripeDate(dispute.evidence_details?.due_by),
    hasEvidence: dispute.evidence_details?.has_evidence ?? false,
    submissionCount: dispute.evidence_details?.submission_count ?? 0,
    amountCents: dispute.amount ?? 0,
    reason: dispute.reason ?? "general",
    stagedEvidence: stagedEvidenceOf(dispute),
  };
}

type DisputeFundsKind = "withdrawn" | "reinstated";

export interface DisputeFundsMovement {
  stripeBalanceTransactionId: string;
  kind: DisputeFundsKind;
  /** Signed as Stripe signs it: negative when funds left the balance. */
  amountCents: number;
  /**
   * Stripe's dispute fee on this transaction: positive when debited, negative
   * when returned.
   */
  feeCents: number;
  currency: string;
  occurredAt: Date;
}

/**
 * The money Stripe moved for a dispute, read off dispute.balance_transactions,
 * which Stripe always sends expanded on the dispute object (so no Stripe call).
 * Stripe reports a withdrawal under the reporting category `dispute` and a
 * reinstatement under `dispute_reversal`; any other category falls back to the
 * sign, money out being a withdrawal.
 */
export function disputeFundsMovements(dispute: Stripe.Dispute): DisputeFundsMovement[] {
  const transactions = (dispute.balance_transactions ?? []) as (
    | Stripe.BalanceTransaction
    | string
  )[];
  const movements: DisputeFundsMovement[] = [];
  for (const bt of transactions) {
    if (typeof bt === "string" || !bt.id) continue;
    const amountCents = bt.amount ?? 0;
    const kind: DisputeFundsKind =
      bt.reporting_category === "dispute_reversal"
        ? "reinstated"
        : bt.reporting_category === "dispute" || amountCents < 0
          ? "withdrawn"
          : "reinstated";
    movements.push({
      stripeBalanceTransactionId: bt.id,
      kind,
      amountCents,
      feeCents: bt.fee ?? 0,
      currency: bt.currency ?? dispute.currency ?? "usd",
      occurredAt: stripeDate(bt.created ?? 0),
    });
  }
  return movements;
}
