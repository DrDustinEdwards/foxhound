// Fill-in chargeback rebuttal letters. Every sentence is a template in the browser. This module
// does not call the dispute drafter (app/lib/disputes/evidence.ts), which writes uncategorized_text
// only from records Foxhound has already stored, and only after a person approves the submission.

export const REBUTTAL_REASONS = [
  "fraudulent",
  "subscription_canceled",
  "product_not_received",
  "product_unacceptable",
  "duplicate",
  "credit_not_processed",
  "unrecognized",
  "general",
] as const;

export type RebuttalReason = (typeof REBUTTAL_REASONS)[number];

export const REBUTTAL_REASON_LABEL: Record<RebuttalReason, string> = {
  fraudulent: "Fraudulent",
  subscription_canceled: "Subscription canceled",
  product_not_received: "Product not received",
  product_unacceptable: "Product unacceptable",
  duplicate: "Duplicate",
  credit_not_processed: "Credit not processed",
  unrecognized: "Unrecognized",
  general: "General",
};

/** Stripe evidence text fields this letter points at. Names match the dispute update allow-list. */
interface EvidenceHint {
  field: string;
  hint: string;
}

export interface LetterInput {
  reason: string;
  company: string;
  product: string;
  customer: string;
  amount: string;
  chargeDate: string;
  reference: string;
  delivery: string;
  tracking: string;
  accessDate: string;
  cancelReceived: string;
  otherCharge: string;
  refundState: string;
  priorCharges: string;
  cardCheck: string;
  detail: string;
}

export interface LetterResult {
  reason: RebuttalReason;
  letter: string;
  evidence: EvidenceHint[];
}

export const EMPTY_LETTER_INPUT: LetterInput = {
  reason: "subscription_canceled",
  company: "",
  product: "",
  customer: "",
  amount: "",
  chargeDate: "",
  reference: "",
  delivery: "",
  tracking: "",
  accessDate: "",
  cancelReceived: "",
  otherCharge: "",
  refundState: "",
  priorCharges: "",
  cardCheck: "",
  detail: "",
};

function token(value: string, label: string): string {
  const trimmed = value.trim();
  return trimmed || `[${label}]`;
}

function reasonOf(value: string): RebuttalReason {
  return (REBUTTAL_REASONS as readonly string[]).includes(value)
    ? (value as RebuttalReason)
    : "subscription_canceled";
}

function opening(input: LetterInput): string {
  const company = token(input.company, "company name");
  const product = token(input.product, "product name");
  const customer = token(input.customer, "customer name");
  const amount = token(input.amount, "amount");
  const date = token(input.chargeDate, "charge date");
  const reference = token(input.reference, "invoice or subscription id");
  return `This letter responds to the dispute on a charge of ${amount} on ${date} for ${product} from ${company}. The customer on the charge is ${customer}. The reference is ${reference}. We are contesting the dispute.`;
}

function closing(): string {
  return "We ask that the dispute be resolved in our favor on the records named below. The letter is the uncategorized text. The other fields hold the records it refers to.";
}

function cardLine(input: LetterInput): string {
  if (input.cardCheck === "matched")
    return "The address check and the card security code matched on this charge.";
  if (input.cardCheck === "unmatched")
    return "The address check or the card security code did not match. Say so plainly rather than claiming a match you do not have.";
  return "State the address check and the card security code result from the charge, and only the result Stripe recorded.";
}

function cancelLine(input: LetterInput): string {
  if (input.cancelReceived === "no")
    return "We have no cancellation request from this customer before the charge.";
  if (input.cancelReceived === "yes")
    return "A cancellation was received. Give the date it was received and whether this charge falls before or after that date. Do not claim there was no cancellation if there was one.";
  return `State whether a cancellation was received before ${token(input.chargeDate, "charge date")}, and the date of any request you do have.`;
}

function deliveryLine(input: LetterInput): string {
  if (input.delivery === "digital") {
    return `This is a digital product. Access on ${token(input.accessDate, "date of access")} is in the access activity log.`;
  }
  if (input.delivery === "physical") {
    return `This is a physical product. The shipment is ${token(input.tracking, "tracking number")}, and the delivery date belongs in the shipping date field.`;
  }
  return "Say whether the product was digital or shipped, and point at the access log or the tracking number. Do not claim delivery you cannot show.";
}

function refundLine(input: LetterInput): string {
  if (input.refundState === "issued")
    return `The credit was issued on ${token(input.detail, "refund date")}. The refund and its date are the record for this reason.`;
  if (input.refundState === "refused")
    return "The credit was refused under the refund policy that was shown before purchase. The refusal explanation should quote that policy, not a policy written for this dispute.";
  if (input.refundState === "not_due")
    return "No credit was due. Say what was delivered and which term of the disclosed refund policy covers that.";
  return "Say whether a credit was issued, refused, or not due, and the date of any refund you did make.";
}

function reasonParagraph(input: LetterInput, reason: RebuttalReason): string {
  const detail = input.detail.trim();
  const extra = detail ? ` ${detail}` : "";
  switch (reason) {
    case "fraudulent":
      return `The cardholder says this charge was not authorized. ${cardLine(input)} Earlier successful charges on the same customer: ${token(input.priorCharges, "number of earlier charges")}. Later access, if you have it, goes in the access activity log, with dates.${extra}`;
    case "subscription_canceled":
      return `The cardholder says the subscription was canceled before this charge. ${cancelLine(input)} The customer accessed the product on ${token(input.accessDate, "date of access")}. The cancellation policy that was shown at signup is the disclosure, and the cancellation rebuttal is this paragraph in short form.${extra}`;
    case "product_not_received":
      return `The cardholder says the product was not received. ${deliveryLine(input)}${extra}`;
    case "product_unacceptable":
      return `The cardholder says the product was unacceptable. What was supplied: ${token(input.detail, "what the customer received")}. ${refundLine({ ...input, detail: "" })}`;
    case "duplicate":
      return `The cardholder says this charge duplicates another. The other charge is ${token(input.otherCharge, "the other charge id")}. These are separate charges when the dates, the amounts, or the references differ. The duplicate charge explanation should say which difference you can show.${extra}`;
    case "credit_not_processed":
      return `The cardholder says a credit was due and was not processed. ${refundLine(input)}`;
    case "unrecognized":
      return `The cardholder says they do not recognize the charge. It is ${token(input.product, "product name")} from ${token(input.company, "company name")}, billed on ${token(input.chargeDate, "charge date")}. Earlier charges that were not disputed: ${token(input.priorCharges, "number of earlier charges")}. The product description should use the name the customer saw at signup.${extra}`;
    case "general":
      return `The cardholder disputed the charge without a more specific reason. The charge is for ${token(input.product, "product name")}, and the service date is ${token(input.chargeDate, "charge date")}. Add only facts you can point at in the other fields.${extra}`;
  }
}

function evidenceFor(reason: RebuttalReason): EvidenceHint[] {
  const letter: EvidenceHint = {
    field: "uncategorized_text",
    hint: "Paste the letter here. Keep it to the facts the other fields support.",
  };
  const product: EvidenceHint = {
    field: "product_description",
    hint: "What you sell, in the words the customer saw. One or two sentences.",
  };
  const communication: EvidenceHint = {
    field: "customer_communication",
    hint: "Emails or messages with this customer about this charge. Dates, not a general claim that you email customers.",
  };
  switch (reason) {
    case "fraudulent":
      return [
        letter,
        product,
        { field: "customer_name", hint: "The customer on the charge." },
        { field: "customer_email_address", hint: "The email on the customer." },
        { field: "billing_address", hint: "The billing address from the charge." },
        { field: "customer_purchase_ip", hint: "The IP on the charge, if Stripe recorded one." },
        { field: "access_activity_log", hint: "Logins or use after the charge, with dates." },
        communication,
      ];
    case "subscription_canceled":
      return [
        letter,
        product,
        {
          field: "cancellation_rebuttal",
          hint: "Whether a cancellation was received before the charge, and the date.",
        },
        {
          field: "cancellation_policy_disclosure",
          hint: "Where the cancellation policy was shown before the customer subscribed.",
        },
        {
          field: "access_activity_log",
          hint: "Use after the date the customer says they canceled.",
        },
        {
          field: "service_date",
          hint: "The date of the charge, or the subscription period it covers.",
        },
        communication,
      ];
    case "product_not_received":
      return [
        letter,
        product,
        { field: "access_activity_log", hint: "For a digital product, access with dates." },
        { field: "shipping_tracking_number", hint: "For a shipped product, the tracking number." },
        { field: "shipping_carrier", hint: "The carrier, if there is one." },
        { field: "shipping_date", hint: "The ship date." },
        { field: "shipping_address", hint: "The address the order was sent to." },
        { field: "service_date", hint: "When the product was supplied." },
        communication,
      ];
    case "duplicate":
      return [
        letter,
        {
          field: "duplicate_charge_id",
          hint: "The id of the other charge the cardholder is pointing at.",
        },
        {
          field: "duplicate_charge_explanation",
          hint: "Why the two charges are different, or that one of them was already refunded.",
        },
        communication,
      ];
    case "credit_not_processed":
      return [
        letter,
        product,
        {
          field: "refund_policy_disclosure",
          hint: "Where the refund policy was shown before purchase.",
        },
        {
          field: "refund_refusal_explanation",
          hint: "Why a credit was issued, refused, or not due, with the date of any refund.",
        },
        communication,
      ];
    case "product_unacceptable":
      return [
        letter,
        product,
        {
          field: "refund_policy_disclosure",
          hint: "Where the refund policy was shown before purchase.",
        },
        {
          field: "refund_refusal_explanation",
          hint: "What was delivered, and how the disclosed policy applies.",
        },
        communication,
      ];
    case "unrecognized":
      return [
        letter,
        product,
        { field: "customer_name", hint: "The customer on the charge." },
        { field: "customer_email_address", hint: "The email on the customer." },
        { field: "billing_address", hint: "The billing address from the charge." },
        { field: "access_activity_log", hint: "Use of the product around the charge, with dates." },
        communication,
      ];
    case "general":
      return [
        letter,
        product,
        { field: "service_date", hint: "When the product or service was supplied." },
        communication,
      ];
  }
}

export function letterInputFromForm(data: FormData): LetterInput {
  const read = (name: keyof LetterInput) => String(data.get(name) ?? "");
  return {
    reason: read("reason"),
    company: read("company"),
    product: read("product"),
    customer: read("customer"),
    amount: read("amount"),
    chargeDate: read("chargeDate"),
    reference: read("reference"),
    delivery: read("delivery"),
    tracking: read("tracking"),
    accessDate: read("accessDate"),
    cancelReceived: read("cancelReceived"),
    otherCharge: read("otherCharge"),
    refundState: read("refundState"),
    priorCharges: read("priorCharges"),
    cardCheck: read("cardCheck"),
    detail: read("detail"),
  };
}

/** The letter and the Stripe evidence fields for one dispute reason. Empty inputs stay as bracketed blanks. */
export function rebuttalLetter(input: LetterInput): LetterResult {
  const reason = reasonOf(input.reason);
  const letter = [opening(input), reasonParagraph(input, reason), closing()].join("\n\n");
  return { reason, letter, evidence: evidenceFor(reason) };
}

/** Which extra inputs the form shows for a reason. The common fields are always shown. */
export function extraFieldsFor(reason: string): (keyof LetterInput)[] {
  switch (reasonOf(reason)) {
    case "fraudulent":
      return ["cardCheck", "priorCharges", "accessDate", "detail"];
    case "subscription_canceled":
      return ["cancelReceived", "accessDate", "detail"];
    case "product_not_received":
      return ["delivery", "tracking", "accessDate", "detail"];
    case "product_unacceptable":
      return ["refundState", "detail"];
    case "duplicate":
      return ["otherCharge", "detail"];
    case "credit_not_processed":
      return ["refundState", "detail"];
    case "unrecognized":
      return ["priorCharges", "detail"];
    case "general":
      return ["detail"];
  }
}
