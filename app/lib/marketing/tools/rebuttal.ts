// Fill-in rebuttal letters for the public tool. Every letter is a template filled with what the
// visitor typed, in the browser. Foxhound's paid dispute draft (draftDisputeEvidence in
// app/lib/disputes/evidence.ts) is a different path: it writes evidence from the merchant's
// charge, subscription, and emails, and it can call a model. This module does not import that
// code and does not call a model, Stripe, or a server.

export interface EvidenceGuide {
  /** Stripe evidence field name, as the Dashboard and the API show it. */
  field: string;
  label: string;
  /** Text the merchant types, or a file they upload. */
  kind: "text" | "file";
  hint: string;
}

export interface LetterFields {
  business: string;
  customer: string;
  amount: string;
  chargeDate: string;
  product: string;
}

export interface RebuttalReason {
  id: string;
  label: string;
  about: string;
  factsHelp: string;
  evidence: EvidenceGuide[];
}

export interface LetterInput extends LetterFields {
  reason: string;
  facts: string;
}

export interface RebuttalLetter {
  reasonId: string;
  reasonLabel: string;
  about: string;
  factsHelp: string;
  letter: string;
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

function blank(value: string, token: string): string {
  const trimmed = value.trim().replace(/\s+/g, " ");
  return trimmed.length > 0 ? trimmed : `[${token}]`;
}

function factsParagraph(facts: string): string {
  const trimmed = facts.trim();
  if (trimmed.length === 0) {
    return "Add the dates, ids, and quotes you can point to. Do not invent a tracking number, a policy, or a conversation.";
  }
  return trimmed;
}

function opening(id: string, fields: Required<LetterFields>): string {
  const { business, customer, amount, chargeDate, product } = fields;
  switch (id) {
    case "fraudulent":
      return `${business} is responding to a claim that ${customer} did not authorize a charge of ${amount} on ${chargeDate} for ${product}. The purchase went through our normal checkout. The customer details, the receipt, and any message we exchanged are the records for this reason.`;
    case "unrecognized":
      return `${business} charged ${amount} on ${chargeDate} for ${product}. ${customer} says the charge is not one they recognize. The name on the statement should be the name they saw when they paid. The receipt, the product description, and their email tie the charge to that purchase.`;
    case "subscription_canceled":
      return `${customer} says the subscription for ${product} was canceled before the charge of ${amount} on ${chargeDate}. The subscription was still active under the terms they accepted. Please review the cancellation policy, when it was shown, and our reply to any cancellation request.`;
    case "product_not_received":
      return `${customer} says they did not receive ${product}. The charge of ${amount} on ${chargeDate} was for that order. For a shipped item, the tracking fields are the evidence. For a digital product, the access log is the evidence. Please use the one that matches how it was delivered.`;
    case "duplicate":
      return `${customer} says the charge of ${amount} on ${chargeDate} for ${product} copies an earlier one. This charge is a separate purchase. Please compare it with the other charge id, when we have one, rather than treating the two as the same payment.`;
    case "credit_not_processed":
      return `${customer} says a credit or refund on the charge of ${amount} on ${chargeDate} for ${product} was not processed. The refund policy, and an explanation of the credit we issued or why the terms were not met, are the records for this reason.`;
    case "product_unacceptable":
      return `${customer} says ${product}, charged at ${amount} on ${chargeDate}, was defective or not as described. The refund policy and our reply to the complaint are the records for this reason.`;
    case "customer_initiated":
      return `${customer} says they canceled, returned, or asked not to be charged for ${product}. The charge was ${amount} on ${chargeDate}. The cancellation and refund terms, and any message from the customer, are the records for this reason.`;
    case "debit_not_authorized":
      return `${customer} says the debit of ${amount} on ${chargeDate} for ${product} was not authorized. The receipt, the cardholder details, and any record that they approved the payment are the records for this reason.`;
    case "bank_cannot_process":
      return `The issuer reported that it could not process a charge of ${amount} on ${chargeDate} for ${product} from ${business}. This is a processing report, not by itself a claim that ${customer} did not buy. The receipt and the product description identify the charge.`;
    case "incorrect_account_details":
      return `The dispute says the account details on the charge of ${amount} on ${chargeDate} for ${product} were wrong. ${business} is providing the name, billing details, and email we were given for ${customer}, along with the receipt.`;
    case "insufficient_funds":
      return `The issuer reported insufficient funds for a charge of ${amount} on ${chargeDate} for ${product}. ${business} is providing the receipt and the product description so the charge can be matched to ${customer}'s purchase.`;
    case "check_returned":
      return `The dispute says a check related to the charge of ${amount} on ${chargeDate} for ${product} was returned. ${business} is providing the receipt and any correspondence with ${customer} about that payment.`;
    default:
      return `${business} is responding to a dispute from ${customer} on a charge of ${amount} on ${chargeDate} for ${product}. The reason given was not more specific. The product description, the receipt, and our record of contact identify the charge.`;
  }
}

/** The letter and the Stripe evidence fields for one reason. Unknown reasons use the general template. */
export function buildRebuttal(input: LetterInput): RebuttalLetter {
  const reason = rebuttalReason(input.reason);
  const fields = {
    business: blank(input.business, "Your business"),
    customer: blank(input.customer, "Customer name"),
    amount: blank(input.amount, "Amount"),
    chargeDate: blank(input.chargeDate, "Charge date"),
    product: blank(input.product, "Product or plan"),
  };
  const letter = [
    "To the card issuer,",
    "",
    opening(reason.id, fields),
    "",
    factsParagraph(input.facts),
    "",
    `We ask that this dispute be decided in favor of ${fields.business}. The evidence fields listed with this letter are where those records belong in Stripe.`,
    "",
    fields.business,
  ].join("\n");
  return {
    reasonId: reason.id,
    reasonLabel: reason.label,
    about: reason.about,
    factsHelp: reason.factsHelp,
    letter,
    evidence: reason.evidence,
  };
}
