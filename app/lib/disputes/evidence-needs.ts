import type { EvidenceFileKind } from "~/lib/disputes/evidence-files";

/** A kind of file that helps answer one dispute reason, and what to capture for it. */
export interface EvidenceNeed {
  kind: EvidenceFileKind;
  hint: string;
}

const MESSAGES: EvidenceNeed = {
  kind: "customer_communication",
  hint: "Emails or chats with the customer about this purchase.",
};
const DELIVERY: EvidenceNeed = {
  kind: "shipping_documentation",
  hint: "The delivery confirmation with the address and date.",
};
const USE: EvidenceNeed = {
  kind: "service_documentation",
  hint: "Logins, downloads, or other use of the account after the purchase.",
};

const UNRECOGNIZED: EvidenceNeed[] = [
  USE,
  MESSAGES,
  DELIVERY,
  { kind: "customer_signature", hint: "A signed contract or delivery receipt." },
  {
    kind: "uncategorized_file",
    hint: "For example, earlier payments the customer made and did not dispute.",
  },
];

const GENERAL: EvidenceNeed[] = [
  MESSAGES,
  USE,
  DELIVERY,
  { kind: "refund_policy", hint: "Your refund policy as the customer saw it." },
];

/** The most useful files first for each dispute reason (docs.stripe.com/disputes/categories). */
const NEEDS: Partial<Record<string, EvidenceNeed[]>> = {
  fraudulent: UNRECOGNIZED,
  unrecognized: UNRECOGNIZED,
  credit_not_processed: [
    { kind: "refund_policy", hint: "Your refund policy, and where checkout shows it." },
    { kind: "cancellation_policy", hint: "Your cancellation policy, and where checkout shows it." },
    MESSAGES,
    {
      kind: "uncategorized_file",
      hint: "For example, the refund in Stripe if you already sent one.",
    },
  ],
  duplicate: [
    {
      kind: "duplicate_charge_documentation",
      hint: "The receipt for the other charge, to show they are separate purchases.",
    },
    DELIVERY,
    USE,
    MESSAGES,
  ],
  product_not_received: [
    DELIVERY,
    USE,
    MESSAGES,
    { kind: "customer_signature", hint: "The signature taken at delivery." },
  ],
  product_unacceptable: [
    { kind: "uncategorized_file", hint: "For example, the product page the customer bought from." },
    { kind: "refund_policy", hint: "Your refund policy, and where checkout shows it." },
    MESSAGES,
    USE,
  ],
  subscription_canceled: [
    { kind: "cancellation_policy", hint: "Your cancellation policy, and where checkout shows it." },
    { kind: "service_documentation", hint: "Use of the account after the charge." },
    MESSAGES,
    { kind: "uncategorized_file", hint: "For example, the page where a customer can cancel." },
  ],
};

export function evidenceNeeds(reason: string): EvidenceNeed[] {
  return NEEDS[reason] ?? GENERAL;
}

/** The reasons a merchant can pick for a dispute that is not in Foxhound. */
export const EVIDENCE_REASONS = [...Object.keys(NEEDS), "general"];
