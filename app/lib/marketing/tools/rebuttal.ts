// Fill-in rebuttal letters for the public tool. Every letter is a template filled with what the
// visitor typed, in the browser. Foxhound's paid dispute draft (draftDisputeEvidence in
// app/lib/disputes/evidence.ts) is a different path: it writes evidence from the merchant's
// charge, subscription, and emails, and it can call a model. This module does not import that
// code and does not call a model, Stripe, or a server.

import { rebuttalReason, type EvidenceGuide } from "~/lib/marketing/tools/rebuttal-reasons";

export type { EvidenceGuide };
export { REBUTTAL_REASONS } from "~/lib/marketing/tools/rebuttal-reasons";

interface LetterFields {
  business: string;
  customer: string;
  amount: string;
  chargeDate: string;
  product: string;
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
