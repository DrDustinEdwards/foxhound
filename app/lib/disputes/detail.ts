import { DISPUTE_FEE_CAP_LABEL, DISPUTE_FEE_PERCENT } from "~/lib/billing/page";
import { humanize } from "@drdustinedwards/site-helpers/text";
import { EVIDENCE_FILE_FIELD } from "~/lib/disputes/evidence-files";
import { DISPUTE_DETAILS_REMOVED_LINE } from "~/lib/disputes/labels";

// Pure pieces of /disputes/:id, client-safe: no database, no Stripe.

export const BACK_LINK_REAL = { href: "/disputes/dashboard", label: "Back to disputes" };
export const BACK_LINK_DEMO = { href: "/disputes/dashboard", label: "All disputes" };

export const NARRATIVE_FIELD = "uncategorized_text";

export const hasNarrative = (evidence: { fieldName: string; fieldValue: string }[]): boolean =>
  evidence.some((e) => e.fieldName === NARRATIVE_FIELD && e.fieldValue.trim() !== "");
export const CUSTOMER_IP_FIELD = "customer_purchase_ip";

export const SHIPPING_TRACKING_FIELD = "shipping_tracking_number";
export const SHIPPING_CARRIER_FIELD = "shipping_carrier";
export const SHIPPING_DATE_FIELD = "shipping_date";
export const SHIPPING_FIELDS = [
  SHIPPING_TRACKING_FIELD,
  SHIPPING_CARRIER_FIELD,
  SHIPPING_DATE_FIELD,
] as const;

export const SHIPPING_CARRIERS = ["UPS", "FedEx", "USPS", "DHL", "Other"] as const;

export const ACCEPT_CONFIRM_LINE = "Accept this dispute? You won't be charged a Foxhound fee.";
/** Shown in Accept's place while an approval stands. */
export const ACCEPT_UNAVAILABLE_APPROVED_LINE =
  "Accept is not available once the evidence has been approved for submission.";

export function deadlineRemaining(days: number | null): string {
  if (days === null) return "No deadline set";
  if (days <= 0) return "Deadline passed";
  if (days === 1) return "1 day remaining";
  return `${days} days remaining`;
}

export function outcomeWord(state: string): string | null {
  if (state === "resolved_won") return "Won";
  if (state === "resolved_lost") return "Lost";
  if (state === "inquiry_closed") return "Inquiry closed";
  return null;
}

const EVIDENCE_FIELD_LABELS: Record<string, string> = {
  billing_address: "Billing address",
  cancellation_policy_disclosure: "Cancellation policy disclosure",
  customer_communication: "Customer communication",
  customer_email_address: "Customer email",
  customer_name: "Customer name",
  customer_purchase_ip: "Purchase IP",
  duplicate_charge_explanation: "Duplicate charge explanation",
  product_description: "Product description",
  refund_policy_disclosure: "Refund policy disclosure",
  service_date: "Service date",
  service_documentation: "Service documentation",
  shipping_address: "Shipping address",
  shipping_carrier: "Shipping carrier",
  shipping_date: "Ship date",
  shipping_tracking_number: "Tracking number",
  subscription_information: "Subscription",
};

export function evidenceFieldLabel(fieldName: string): string {
  return EVIDENCE_FIELD_LABELS[fieldName] ?? humanize(fieldName);
}

/** A row's value in words: a file Stripe holds is only an id. */
export function evidenceFieldText(row: { fieldValue: string; fromStripe: boolean }): string {
  return row.fromStripe && /^file_\w+$/.test(row.fieldValue)
    ? `File in Stripe (${row.fieldValue})`
    : row.fieldValue;
}

/** In place of the evidence when there is none: `removed` when the nightly job deleted it. */
export const noEvidenceLine = (removed: boolean): string =>
  removed
    ? DISPUTE_DETAILS_REMOVED_LINE
    : "Foxhound found no records for this charge to draft evidence from.";

/** Above the evidence when some of it came from the dispute at Stripe. */
export const EVIDENCE_IN_STRIPE_LINE =
  'Fields marked "in Stripe" were already on the dispute. Foxhound keeps them and submits them with the rest. The subscription and the email log go below any narrative already in Stripe. Change these fields in Stripe.';

export interface EvidenceRowLike {
  id: string;
  fieldName: string;
  fieldValue: string;
  fromStripe: boolean;
}

export function splitEvidence(
  evidence: EvidenceRowLike[],
  ipEditable: boolean,
  shippingEditable = false,
): {
  structured: EvidenceRowLike[];
  narrative: string;
  customerIp: string;
  shipping: Record<(typeof SHIPPING_FIELDS)[number], string>;
} {
  const value = (name: string) => evidence.find((e) => e.fieldName === name)?.fieldValue ?? "";
  const narrative = value(NARRATIVE_FIELD);
  const customerIp = value(CUSTOMER_IP_FIELD);
  const shipping = {
    [SHIPPING_TRACKING_FIELD]: value(SHIPPING_TRACKING_FIELD),
    [SHIPPING_CARRIER_FIELD]: value(SHIPPING_CARRIER_FIELD),
    [SHIPPING_DATE_FIELD]: value(SHIPPING_DATE_FIELD),
  };
  const structured = evidence
    .filter((e) => e.fieldName !== NARRATIVE_FIELD)
    // A merchant's uploaded file has its own section, Evidence files.
    .filter((e) => e.fieldName !== EVIDENCE_FILE_FIELD)
    .filter((e) => !(ipEditable && e.fieldName === CUSTOMER_IP_FIELD))
    .filter(
      (e) => !(shippingEditable && (SHIPPING_FIELDS as readonly string[]).includes(e.fieldName)),
    )
    .filter((e) => e.fieldValue.trim() !== "");
  return { structured, narrative, customerIp, shipping };
}

export function disputeFeeTerms(): string {
  return `${DISPUTE_FEE_PERCENT}% of the disputed amount, capped at ${DISPUTE_FEE_CAP_LABEL}`;
}

/** The line beside a held-back Approve. */
export const UNSAVED_APPROVE_LINE =
  "You have unsaved changes. Save your draft first: Approve submits the saved draft.";
