import { humanize } from "@drdustinedwards/site-helpers/text";
import type { disputes } from "~/db";
import { DAY_MS, type DisputeState, RETENTION_DISPUTE_FILES_DAYS } from "~/lib/constants";
import type { Tone } from "~/lib/recovery/labels";

export const DISPUTE_STATE_LABELS: Record<DisputeState, string> = {
  draft: "Draft",
  pending_review: "Pending review",
  approved: "Approved",
  submitted: "Submitted",
  resolved_won: "Won",
  resolved_lost: "Lost",
  inquiry_closed: "Inquiry closed",
};

export const RESOLVED_DISPUTE_STATES: readonly DisputeState[] = [
  "resolved_won",
  "resolved_lost",
  "inquiry_closed",
];

/**
 * warning_* statuses. An inquiry is the issuer asking before any chargeback: no money moves, never won or lost.
 */
export function isInquiryStatus(status: string | null | undefined): boolean {
  return typeof status === "string" && status.startsWith("warning_");
}

export const SUBMITTED_EXTERNALLY = "merchant_or_stripe";

/** Shown for approval.ts waitsOnBank. */
export const ANSWERED_IN_STRIPE_LABEL = "Answered in Stripe";

export const SUBMITTED_AUTOMATICALLY = "foxhound_auto";

export interface DisputeListStatusInput {
  state: string;
  submittedBy: string | null;
  hasEvidence: boolean;
  stripeStatus?: string | null;
}

/**
 * Never shown, because Foxhound records neither: "Stripe handling" (Smart
 * Disputes availability is not tracked) and "Accepted" (a dispute closed as
 * charge_refunded does not resolve Foxhound's state machine).
 */
export function disputeListStatus(input: DisputeListStatusInput): { label: string; tone: Tone } {
  if (input.state === "inquiry_closed")
    return { label: DISPUTE_STATE_LABELS.inquiry_closed, tone: "neutral" };
  if (
    isInquiryStatus(input.stripeStatus) &&
    input.state !== "submitted" &&
    !isDisputeResolved(input.state)
  ) {
    return { label: "Inquiry", tone: "neutral" };
  }
  switch (input.state) {
    case "resolved_won":
      return { label: "Won", tone: "success" };
    case "resolved_lost":
      return { label: "Lost", tone: "failure" };
    case "submitted":
      return {
        label: input.submittedBy === SUBMITTED_EXTERNALLY ? "Submitted externally" : "We submitted",
        tone: "neutral",
      };
    case "pending_review":
    case "approved":
      return {
        label: input.hasEvidence ? "Evidence ready" : DISPUTE_STATE_LABELS[input.state],
        tone: "neutral",
      };
    case "draft":
      return { label: DISPUTE_STATE_LABELS.draft, tone: "neutral" };
    default:
      return { label: "Unknown", tone: "neutral" };
  }
}

/**
 * Accepts a plain string (a raw DB read is not statically narrowed to
 * DisputeState even though the CHECK constraint guarantees membership).
 */
export function isDisputeResolved(state: string): boolean {
  return (RESOLVED_DISPUTE_STATES as readonly string[]).includes(state);
}

/**
 * The customer's details on a dispute, blanked when the account is deleted (account-scrub.server.ts) and once the
 * dispute has been closed for RETENTION_DISPUTE_FILES_DAYS (evidence-retention.server.ts).
 */
export const DISPUTE_DETAILS_ERASED = {
  customerEmail: null,
  customerName: null,
  customerIp: null,
  billingAddress: null,
  avsResult: null,
  cvvResult: null,
  radarRiskScore: null,
  radarRiskLevel: null,
  threeDSecure: null,
  priorChargesCount: null,
  priorChargesTotal: null,
  priorChargesJson: null,
  subscriptionJson: null,
  recoveryEmailsJson: null,
  structuredEvidenceJson: null,
  aiResponseText: null,
  triageReasoning: null,
  shippingTrackingNumber: null,
  shippingCarrier: null,
  shippingDate: null,
} satisfies Partial<typeof disputes.$inferInsert>;

export const DISPUTE_DETAILS_NOT_KEPT_LINE = `Foxhound does not keep customer details or evidence on a dispute that closed more than ${RETENTION_DISPUTE_FILES_DAYS} days ago.`;

/** Past the window with every detail blank, so a page says why. Nothing records whether there ever were any, so the
 *  words above are true either way. */
export function disputeDetailsNotKept(
  dispute: Pick<
    typeof disputes.$inferSelect,
    "state" | "resolvedAt" | keyof typeof DISPUTE_DETAILS_ERASED
  >,
  nowMs: number,
): boolean {
  return (
    isDisputeResolved(dispute.state) &&
    dispute.resolvedAt !== null &&
    dispute.resolvedAt.getTime() < nowMs - RETENTION_DISPUTE_FILES_DAYS * DAY_MS &&
    (Object.keys(DISPUTE_DETAILS_ERASED) as (keyof typeof DISPUTE_DETAILS_ERASED)[]).every(
      (column) => dispute[column] === null,
    )
  );
}

// Stripe's dispute reason codes, as a merchant should read them.
const DISPUTE_REASON_LABELS: Record<string, string> = {
  bank_cannot_process: "Bank cannot process",
  check_returned: "Check returned",
  credit_not_processed: "Credit not processed",
  customer_initiated: "Customer initiated",
  debit_not_authorized: "Debit not authorized",
  duplicate: "Duplicate",
  fraudulent: "Fraudulent",
  general: "General",
  incorrect_account_details: "Incorrect account details",
  insufficient_funds: "Insufficient funds",
  product_not_received: "Product not received",
  product_unacceptable: "Product unacceptable",
  subscription_canceled: "Subscription canceled",
  unrecognized: "Unrecognized",
};

/**
 * A dispute reason in sentence case. Unmapped codes are de-underscored and
 * sentence-cased rather than dropped, because Stripe adds reason codes and a
 * blank cell is worse than an imperfect label.
 */
export function humanizeDisputeReason(reason: string | null): string {
  if (!reason) return "Unknown";
  const mapped = DISPUTE_REASON_LABELS[reason];
  if (mapped) return mapped;
  return humanize(reason) || "Unknown";
}

/**
 * Whole days until `deadline`, rounded up. Null passes through so a dispute
 * with no deadline renders nothing rather than a bogus count.
 */
export function daysUntilDeadline(deadline: Date | null, nowMs: number): number | null {
  if (!deadline) return null;
  return Math.ceil((deadline.getTime() - nowMs) / DAY_MS);
}

export type DeadlineUrgency = "overdue" | "urgent" | "soon" | "normal";

/**
 * Exported so the /product/disputes copy states the same numbers the dashboard colors by.
 */
export const DEADLINE_URGENT_DAYS = 3;
export const DEADLINE_SOON_DAYS = 7;

/** Urgency band for an evidence deadline. */
export function deadlineUrgency(daysRemaining: number | null): DeadlineUrgency {
  if (daysRemaining === null) return "normal";
  if (daysRemaining <= 0) return "overdue";
  if (daysRemaining <= DEADLINE_URGENT_DAYS) return "urgent";
  if (daysRemaining <= DEADLINE_SOON_DAYS) return "soon";
  return "normal";
}

const DEADLINE_CLASS_NAME: Record<DeadlineUrgency, string> = {
  overdue: "fh-error",
  urgent: "fh-error",
  soon: "fh-brand",
  normal: "fh-quiet",
};

export function deadlineClassName(urgency: DeadlineUrgency): string {
  return DEADLINE_CLASS_NAME[urgency];
}

/**
 * The deadline phrase a merchant reads: how long is left, or that it has
 * passed. Returns null when there is no deadline to describe.
 */
export function deadlineLabel(daysRemaining: number | null): string | null {
  if (daysRemaining === null) return null;
  if (daysRemaining <= 0) return "Deadline passed";
  if (daysRemaining === 1) return "1 day left";
  return `${daysRemaining} days left`;
}

export function deadlineShort(daysRemaining: number | null, resolved: boolean): string {
  if (resolved || daysRemaining === null) return "";
  return `${daysRemaining}d`;
}
