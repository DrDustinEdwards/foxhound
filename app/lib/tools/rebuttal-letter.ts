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
  "customer_initiated",
  "general",
  "bank_cannot_process",
  "check_returned",
  "debit_not_authorized",
  "incorrect_account_details",
  "insufficient_funds",
  "noncompliant",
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
  customer_initiated: "Customer initiated",
  general: "General",
  bank_cannot_process: "Bank cannot process",
  check_returned: "Check returned",
  debit_not_authorized: "Debit not authorized",
  incorrect_account_details: "Incorrect account details",
  insufficient_funds: "Insufficient funds",
  noncompliant: "Noncompliant",
};

/** A Stripe dispute evidence field. Files are uploads. Text fields are typed. */
interface EvidenceHint {
  field: string;
  hint: string;
  kind: "text" | "file";
}

const FILE_FIELDS = new Set([
  "cancellation_policy",
  "customer_communication",
  "customer_signature",
  "duplicate_charge_documentation",
  "receipt",
  "refund_policy",
  "service_documentation",
  "shipping_documentation",
  "uncategorized_file",
]);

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

function cardLine(input: LetterInput): string {
  if (input.cardCheck === "matched")
    return "The address check and the card security code matched on this charge.";
  if (input.cardCheck === "unmatched")
    return "The address check or the card security code did not match on this charge.";
  return "[address check and security code result]";
}

function cancelLine(input: LetterInput): string {
  if (input.cancelReceived === "no")
    return "We have no cancellation request from this customer before the charge.";
  if (input.cancelReceived === "yes")
    return `A cancellation was received on ${token(input.detail, "cancellation date")}.`;
  return "[whether a cancellation was received before the charge, and the date]";
}

function deliveryLine(input: LetterInput): string {
  if (input.delivery === "digital") {
    return `This is a digital product. Access on ${token(input.accessDate, "date of access")}.`;
  }
  if (input.delivery === "physical") {
    return `This is a physical product. Tracking number: ${token(input.tracking, "tracking number")}. Ship date: ${token(input.detail, "ship date")}.`;
  }
  return "[digital access date, or tracking number and ship date]";
}

function refundLine(input: LetterInput): string {
  if (input.refundState === "issued")
    return `The credit was issued on ${token(input.detail, "refund date")}.`;
  if (input.refundState === "refused")
    return `The credit was refused. ${token(input.detail, "the policy term that applies")}`;
  if (input.refundState === "not_due")
    return `No credit was due. ${token(input.detail, "what was delivered")}`;
  return "[whether a credit was issued, refused, or not due, and the date of any refund]";
}

function fact(detail: string): string {
  const trimmed = detail.trim();
  return trimmed ? ` ${trimmed}` : "";
}

function reasonParagraph(input: LetterInput, reason: RebuttalReason): string {
  const extra = fact(input.detail);
  switch (reason) {
    case "fraudulent":
      return `The cardholder says this charge was not authorized. ${cardLine(input)} Earlier successful charges on the same customer: ${token(input.priorCharges, "number of earlier charges")}. Access after the charge: ${token(input.accessDate, "date of access")}.${fact(input.detail)}`;
    case "subscription_canceled":
      return `The cardholder says the subscription was canceled before this charge. ${cancelLine(input)} Access after that date: ${token(input.accessDate, "date of access")}.`;
    case "product_not_received":
      return `The cardholder says the product was not received. ${deliveryLine(input)}`;
    case "product_unacceptable":
      return `The cardholder says the product was unacceptable. What was supplied: ${token(input.detail, "what the customer received")}. ${refundLine({ ...input, detail: "" })}`;
    case "duplicate":
      return `The cardholder says this charge duplicates another. The other charge id is ${token(input.otherCharge, "other charge id")}. ${token(input.detail, "the difference between the two charges, or the refund already issued")}.`;
    case "credit_not_processed":
      return `The cardholder says a credit was due and was not processed. ${refundLine(input)}`;
    case "unrecognized":
      return `The cardholder says they do not recognize the charge. It is ${token(input.product, "product name")} from ${token(input.company, "company name")}, billed on ${token(input.chargeDate, "charge date")}. Earlier charges that were not disputed: ${token(input.priorCharges, "number of earlier charges")}.${extra}`;
    case "customer_initiated":
      return `The cardholder started this dispute. The charge is ${token(input.product, "product name")} from ${token(input.company, "company name")} on ${token(input.chargeDate, "charge date")}.${extra}`;
    case "general":
      return `The cardholder disputed the charge without a more specific reason. The charge is for ${token(input.product, "product name")} on ${token(input.chargeDate, "charge date")}.${extra}`;
    case "bank_cannot_process":
      return `The cardholder's bank says it could not process the charge of ${token(input.amount, "amount")} on ${token(input.chargeDate, "charge date")}.${extra}`;
    case "check_returned":
      return `The dispute is a returned check for ${token(input.amount, "amount")} on ${token(input.chargeDate, "charge date")}.${extra}`;
    case "debit_not_authorized":
      return `The cardholder says the debit of ${token(input.amount, "amount")} on ${token(input.chargeDate, "charge date")} was not authorized.${extra}`;
    case "incorrect_account_details":
      return `The dispute says the account details on the charge of ${token(input.amount, "amount")} were incorrect.${extra}`;
    case "insufficient_funds":
      return `The dispute reason is insufficient funds for the charge of ${token(input.amount, "amount")} on ${token(input.chargeDate, "charge date")}.${extra}`;
    case "noncompliant":
      return `The dispute says the charge of ${token(input.amount, "amount")} on ${token(input.chargeDate, "charge date")} did not follow a network rule.${extra}`;
  }
}

function evidenceRows(reason: RebuttalReason): { field: string; hint: string }[] {
  const letter = {
    field: "uncategorized_text",
    hint: "Paste the letter here. State only facts your other evidence backs.",
  };
  const product = {
    field: "product_description",
    hint: "What you sell, in the words the customer saw. One or two sentences.",
  };
  const communication = {
    field: "customer_communication",
    hint: "Messages with this customer about this charge.",
  };
  const cancellationPolicy = {
    field: "cancellation_policy",
    hint: "The cancellation policy as the customer was shown it.",
  };
  const refundPolicy = {
    field: "refund_policy",
    hint: "The refund policy as the customer was shown it.",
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
        cancellationPolicy,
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
        {
          field: "shipping_documentation",
          hint: "Proof of delivery, if you have it.",
        },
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
          hint: "A difference you can show, or that one charge was already refunded. A different charge id is not that difference.",
        },
        {
          field: "duplicate_charge_documentation",
          hint: "The two charges, if a document shows them.",
        },
        communication,
      ];
    case "credit_not_processed":
      return [
        letter,
        product,
        refundPolicy,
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
        refundPolicy,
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
    case "customer_initiated":
    case "bank_cannot_process":
    case "check_returned":
    case "debit_not_authorized":
    case "incorrect_account_details":
    case "insufficient_funds":
    case "noncompliant":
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
  const letter = [
    opening(input),
    reasonParagraph(input, reason),
    "We ask that the dispute be resolved in our favor.",
  ].join("\n\n");
  const evidence = evidenceRows(reason).map((row): EvidenceHint => ({
    ...row,
    kind: FILE_FIELDS.has(row.field) ? "file" : "text",
  }));
  return { reason, letter, evidence };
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
    case "customer_initiated":
    case "bank_cannot_process":
    case "check_returned":
    case "debit_not_authorized":
    case "incorrect_account_details":
    case "insufficient_funds":
    case "noncompliant":
      return ["detail"];
  }
}

const REASON_FIELDS = [
  "delivery",
  "tracking",
  "accessDate",
  "cancelReceived",
  "otherCharge",
  "refundState",
  "priorCharges",
  "cardCheck",
  "detail",
] as const satisfies readonly (keyof LetterInput)[];

/** Extra inputs to blank when the dispute reason changes. The free-text field changes meaning, so it is always cleared. Hidden inputs are cleared too, or they would still be submitted. */
export function fieldsClearedOnReasonChange(previous: string, next: string): (keyof LetterInput)[] {
  if (!previous || previous === next) return [];
  const keep = new Set<string>(extraFieldsFor(next));
  return REASON_FIELDS.filter((name) => name === "detail" || !keep.has(name));
}

/** The label on the free-text field. It changes with the reason, and the value is cleared when the reason changes. */
export function detailLabel(reason: string): string {
  switch (reasonOf(reason)) {
    case "subscription_canceled":
      return "Cancellation date, if one was received";
    case "product_unacceptable":
      return "What the customer received";
    case "credit_not_processed":
      return "Refund date, or the policy term";
    case "duplicate":
      return "The difference, or the refund already issued";
    case "product_not_received":
      return "Ship date, if it was shipped";
    default:
      return "One fact you can document";
  }
}

/** What goes beside an evidence field name: its hint, marked when the field takes a file. */
export function evidenceHint(item: { kind: "text" | "file"; hint: string }): string {
  return item.kind === "file" ? `A file. ${item.hint}` : item.hint;
}
