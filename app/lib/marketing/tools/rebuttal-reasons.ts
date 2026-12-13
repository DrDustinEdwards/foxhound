// Which Stripe evidence fields each dispute reason needs, for the free rebuttal tool.
// The letter text is built in rebuttal.ts. Neither file calls the paid evidence draft.

export interface EvidenceGuide {
  /** Stripe evidence field name, as the Dashboard and the API show it. */
  field: string;
  label: string;
  /** Text the merchant types, or a file they upload. */
  kind: "text" | "file";
  hint: string;
}

interface RebuttalReason {
  id: string;
  label: string;
  about: string;
  factsHelp: string;
  evidence: EvidenceGuide[];
}

const LETTER = (hint: string): EvidenceGuide => ({
  field: "uncategorized_text",
  label: "Evidence narrative",
  kind: "text",
  hint,
});

const PRODUCT: EvidenceGuide = {
  field: "product_description",
  label: "Product description",
  kind: "text",
  hint: "What was sold, in a sentence a reviewer can match to the charge.",
};

const RECEIPT: EvidenceGuide = {
  field: "receipt",
  label: "Receipt",
  kind: "file",
  hint: "The receipt or invoice for this charge.",
};

const COMMUNICATION: EvidenceGuide = {
  field: "customer_communication",
  label: "Customer communication",
  kind: "text",
  hint: "What the customer actually wrote to you, or what you sent them. Skip it if there was none.",
};

const NAME: EvidenceGuide = {
  field: "customer_name",
  label: "Customer name",
  kind: "text",
  hint: "The name on the purchase.",
};

const EMAIL: EvidenceGuide = {
  field: "customer_email_address",
  label: "Customer email",
  kind: "text",
  hint: "The email used at checkout.",
};

const BILLING: EvidenceGuide = {
  field: "billing_address",
  label: "Billing address",
  kind: "text",
  hint: "The billing address collected for the charge.",
};

const IP: EvidenceGuide = {
  field: "customer_purchase_ip",
  label: "Purchase IP",
  kind: "text",
  hint: "The IP address Stripe recorded for the purchase, if you have it.",
};

const SERVICE_DATE: EvidenceGuide = {
  field: "service_date",
  label: "Service date",
  kind: "text",
  hint: "The date the product was provided or the subscription period started.",
};

const CANCEL_POLICY: EvidenceGuide = {
  field: "cancellation_policy",
  label: "Cancellation policy",
  kind: "file",
  hint: "The cancellation policy that was in force.",
};

const CANCEL_SHOWN: EvidenceGuide = {
  field: "cancellation_policy_disclosure",
  label: "Cancellation policy disclosure",
  kind: "text",
  hint: "Where the customer saw the policy: checkout, a checkbox, or a page they opened.",
};

const CANCEL_REPLY: EvidenceGuide = {
  field: "cancellation_rebuttal",
  label: "Cancellation rebuttal",
  kind: "text",
  hint: "When they asked to cancel, if they did, and what happened after that request.",
};

const REFUND_POLICY: EvidenceGuide = {
  field: "refund_policy",
  label: "Refund policy",
  kind: "file",
  hint: "The refund policy that was in force.",
};

const REFUND_SHOWN: EvidenceGuide = {
  field: "refund_policy_disclosure",
  label: "Refund policy disclosure",
  kind: "text",
  hint: "Where the customer saw the refund policy.",
};

const REFUND_WHY: EvidenceGuide = {
  field: "refund_refusal_explanation",
  label: "Refund explanation",
  kind: "text",
  hint: "Whether a refund was issued, and if not, why, in the terms they accepted.",
};

const REASONS: readonly RebuttalReason[] = [
  {
    id: "fraudulent",
    label: "Fraudulent",
    about: "The cardholder tells their bank they did not authorize the charge.",
    factsHelp:
      "Optional: a prior purchase, a card check that passed, or a message from the customer. Leave out anything you cannot point to.",
    evidence: [
      PRODUCT,
      NAME,
      EMAIL,
      BILLING,
      IP,
      RECEIPT,
      COMMUNICATION,
      {
        field: "access_activity_log",
        label: "Access activity log",
        kind: "text",
        hint: "Sign-ins or use of the product after the purchase, if you have that log.",
      },
      LETTER("Paste the letter, or a shorter version of it."),
    ],
  },
  {
    id: "unrecognized",
    label: "Unrecognized",
    about: "The cardholder says they do not recognize the charge on their statement.",
    factsHelp:
      "Optional: the descriptor they would have seen, and where they bought it. A recognizable descriptor is the point of this reason.",
    evidence: [
      PRODUCT,
      NAME,
      EMAIL,
      BILLING,
      RECEIPT,
      COMMUNICATION,
      SERVICE_DATE,
      LETTER("Paste the letter, or a shorter version of it."),
    ],
  },
  {
    id: "subscription_canceled",
    label: "Subscription canceled",
    about: "The cardholder says they canceled before this charge.",
    factsHelp:
      "Optional: the date they asked to cancel, or that you have no cancellation request, and whether they kept using the product.",
    evidence: [
      CANCEL_POLICY,
      CANCEL_SHOWN,
      CANCEL_REPLY,
      COMMUNICATION,
      REFUND_POLICY,
      REFUND_SHOWN,
      SERVICE_DATE,
      PRODUCT,
      LETTER("Paste the letter, or a shorter version of it."),
    ],
  },
  {
    id: "product_not_received",
    label: "Product not received",
    about: "The cardholder says the product or service never arrived.",
    factsHelp:
      "Optional: carrier, tracking number, ship date, or how a digital product was opened.",
    evidence: [
      {
        field: "shipping_tracking_number",
        label: "Tracking number",
        kind: "text",
        hint: "The tracking number, for a shipped item.",
      },
      {
        field: "shipping_carrier",
        label: "Shipping carrier",
        kind: "text",
        hint: "The carrier that took the shipment.",
      },
      {
        field: "shipping_date",
        label: "Ship date",
        kind: "text",
        hint: "The date it shipped.",
      },
      {
        field: "shipping_address",
        label: "Shipping address",
        kind: "text",
        hint: "The address it was sent to.",
      },
      {
        field: "shipping_documentation",
        label: "Shipping documentation",
        kind: "file",
        hint: "A label, receipt, or delivery confirmation.",
      },
      {
        field: "access_activity_log",
        label: "Access activity log",
        kind: "text",
        hint: "For a digital product, when they signed in or downloaded it.",
      },
      COMMUNICATION,
      PRODUCT,
      LETTER("Paste the letter, or a shorter version of it."),
    ],
  },
  {
    id: "duplicate",
    label: "Duplicate",
    about: "The cardholder says this charge copies an earlier one.",
    factsHelp: "Optional: the other charge id, and why this one is a separate purchase.",
    evidence: [
      {
        field: "duplicate_charge_id",
        label: "Other charge id",
        kind: "text",
        hint: "The Stripe charge id of the earlier payment, if there was one.",
      },
      {
        field: "duplicate_charge_explanation",
        label: "Duplicate charge explanation",
        kind: "text",
        hint: "Why this charge is not a copy of the other one.",
      },
      {
        field: "duplicate_charge_documentation",
        label: "Duplicate charge documentation",
        kind: "file",
        hint: "A receipt or screenshot that shows the two charges apart.",
      },
      COMMUNICATION,
      RECEIPT,
      LETTER("Paste the letter, or a shorter version of it."),
    ],
  },
  {
    id: "credit_not_processed",
    label: "Credit not processed",
    about: "The cardholder says a refund or credit was not applied.",
    factsHelp:
      "Optional: the refund date, the amount credited, or why the refund terms were not met.",
    evidence: [
      REFUND_POLICY,
      REFUND_SHOWN,
      REFUND_WHY,
      COMMUNICATION,
      RECEIPT,
      LETTER("Paste the letter, or a shorter version of it."),
    ],
  },
  {
    id: "product_unacceptable",
    label: "Product unacceptable",
    about: "The cardholder says the product was defective, damaged, or not as described.",
    factsHelp:
      "Optional: what they complained about, and what you offered under the refund policy.",
    evidence: [
      REFUND_POLICY,
      REFUND_SHOWN,
      REFUND_WHY,
      COMMUNICATION,
      PRODUCT,
      LETTER("Paste the letter, or a shorter version of it."),
    ],
  },
  {
    id: "customer_initiated",
    label: "Customer initiated",
    about: "The cardholder says they canceled, returned the product, or asked not to be charged.",
    factsHelp:
      "Optional: the date of the request, and whether the product was still available after it.",
    evidence: [
      CANCEL_POLICY,
      CANCEL_REPLY,
      REFUND_POLICY,
      COMMUNICATION,
      PRODUCT,
      SERVICE_DATE,
      LETTER("Paste the letter, or a shorter version of it."),
    ],
  },
  {
    id: "debit_not_authorized",
    label: "Debit not authorized",
    about: "The cardholder says this debit was not authorized.",
    factsHelp: "Optional: how they approved the payment, such as a checkout step you can document.",
    evidence: [
      NAME,
      EMAIL,
      IP,
      BILLING,
      RECEIPT,
      COMMUNICATION,
      PRODUCT,
      {
        field: "customer_signature",
        label: "Customer signature",
        kind: "file",
        hint: "A signature or other approval record, if you collected one.",
      },
      LETTER("Paste the letter, or a shorter version of it."),
    ],
  },
  {
    id: "general",
    label: "General",
    about: "The dispute arrived without a more specific reason.",
    factsHelp:
      "Optional: the one fact that identifies this charge, and nothing you cannot document.",
    evidence: [
      PRODUCT,
      COMMUNICATION,
      RECEIPT,
      SERVICE_DATE,
      LETTER("Paste the letter, or a shorter version of it."),
    ],
  },
  {
    id: "bank_cannot_process",
    label: "Bank cannot process",
    about:
      "The issuer reported that it could not process the charge. That is often a processing problem, not a claim that nobody bought.",
    factsHelp: "Optional: anything that ties the charge to the purchase, such as an order id.",
    evidence: [
      PRODUCT,
      RECEIPT,
      COMMUNICATION,
      LETTER("Paste the letter, or a shorter version of it."),
    ],
  },
  {
    id: "incorrect_account_details",
    label: "Incorrect account details",
    about: "The dispute says the account details on the charge were wrong.",
    factsHelp: "Optional: the details the customer entered, as you stored them.",
    evidence: [
      NAME,
      BILLING,
      EMAIL,
      RECEIPT,
      PRODUCT,
      LETTER("Paste the letter, or a shorter version of it."),
    ],
  },
  {
    id: "insufficient_funds",
    label: "Insufficient funds",
    about:
      "The issuer reported insufficient funds. Identify the charge so it can be matched to the purchase.",
    factsHelp: "Optional: an order id or invoice number.",
    evidence: [PRODUCT, RECEIPT, LETTER("Paste the letter, or a shorter version of it.")],
  },
  {
    id: "check_returned",
    label: "Check returned",
    about: "The dispute says a check related to the payment was returned.",
    factsHelp: "Optional: the check number or the date it was returned, if you have it.",
    evidence: [
      RECEIPT,
      COMMUNICATION,
      PRODUCT,
      LETTER("Paste the letter, or a shorter version of it."),
    ],
  },
];

export const REBUTTAL_REASONS: readonly RebuttalReason[] = REASONS;

const DEFAULT_REASON = REASONS[0];

export function rebuttalReason(id: string): RebuttalReason {
  return REASONS.find((reason) => reason.id === id) ?? DEFAULT_REASON;
}
