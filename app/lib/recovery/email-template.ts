import { escapeHtml } from "@dustinedwards/site-runtime/html";

import type { EmailCopy } from "./email-generation";

// Deterministic dunning copy, used when generation cannot be. It must itself pass `passesQualityGate`.

export interface TemplateEmailInput {
  merchantName: string;
  /** A DeclineCategory, or whatever a stored row holds. */
  declineCategory: string;
  /** E.g. "$49.00". */
  amountFormatted: string;
  /** failed_payments.plan_name, raw; null names the amount alone. */
  purchase?: string | null;
  /** The click-tracked card-update URL. */
  updateUrl: string;
  stepType?: string;
  /** Set when the payment is older than the step's usual words say (schedule.ts unpaidSince). */
  unpaidSince?: Date | null;
  /** Raw. */
  customerName?: string | null;
  /** Raw. */
  senderName?: string | null;
}

// No template says what happens to the customer's account or service: Foxhound does not know, so a warning could
// be false. Names are escaped, and each template passes the quality gate (no dash, AI tell or schedule leak).

interface StepTemplateVars {
  customerName: string;
  /** "$49.00 for Gold Plan", or the amount alone. */
  amount: string;
  senderName: string;
  updateUrl: string;
}

/** failed_payments.kind hand_paid_invoice. Not a decline category: it only chooses words, here and in
 *  email-generation.ts. */
export const HAND_PAID_COPY = "hand_paid";
/** failed_payments.kind checkout or payment. A one-time purchase, so nothing about a subscription, retry or card
 *  on file. */
export const ONE_TIME_COPY = "one_time";

/** Alone in its paragraph, so the email shows only a button; a link inside a sentence is also repeated below it as one. */
const button = (url: string, label = "Update Payment Method"): string =>
  `<p><a href="${url}">${label}</a></p>`;

export const failureDate = (at: Date): string =>
  at.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/** In place of a step's own words when they would misstate how old the payment is. */
const STILL_UNPAID = {
  subject: "Your payment is still unpaid",
  body: (v: StepTemplateVars, since: Date) =>
    [
      `<p>Hi ${v.customerName},</p>`,
      `<p>Your payment of ${v.amount} did not go through on ${failureDate(since)} and is still unpaid. You can settle it by updating your payment method.</p>`,
      button(v.updateUrl),
      `<p>${v.senderName}</p>`,
    ].join("\n"),
};

const STEP_TEMPLATES: Record<string, { subject: string; body: (v: StepTemplateVars) => string }> = {
  email_day1: {
    subject: "Your payment didn't go through",
    body: (v) =>
      [
        `<p>Hi ${v.customerName},</p>`,
        `<p>Your recent payment of ${v.amount} didn't process. This usually happens with an expired card or a temporary bank issue.</p>`,
        `<p>You can update your payment method here:</p>`,
        button(v.updateUrl),
        `<p>${v.senderName}</p>`,
      ].join("\n"),
  },
  email_day3: {
    subject: "Still having trouble with your payment",
    body: (v) =>
      [
        `<p>Hi ${v.customerName},</p>`,
        `<p>We still haven't been able to process your payment of ${v.amount}. Updating your payment method is usually all it takes.</p>`,
        button(v.updateUrl),
        `<p>${v.senderName}</p>`,
      ].join("\n"),
  },
  email_day7: {
    subject: "Your payment is still unpaid",
    body: (v) =>
      [
        `<p>Hi ${v.customerName},</p>`,
        `<p>It has been a week since your payment of ${v.amount} failed. You can settle it by updating your payment method.</p>`,
        button(v.updateUrl),
        `<p>${v.senderName}</p>`,
      ].join("\n"),
  },
  // Day 14 does not claim the update restores the account: finalizeCardUpdateSession charges nothing.
  email_day14: {
    subject: "Two weeks since your payment failed",
    body: (v) =>
      [
        `<p>Hi ${v.customerName},</p>`,
        `<p>It has been two weeks since your payment of ${v.amount} did not go through. Updating your payment method only takes a minute.</p>`,
        button(v.updateUrl),
        `<p>${v.senderName}</p>`,
      ].join("\n"),
  },
  email_day30: {
    subject: "Last reminder about your payment",
    body: (v) =>
      [
        `<p>Hi ${v.customerName},</p>`,
        `<p>This is the last automatic reminder about your payment of ${v.amount}, which has not gone through. You can still settle it by updating your payment method.</p>`,
        button(v.updateUrl),
        `<p>${v.senderName}</p>`,
      ].join("\n"),
  },
};

function orFallback(value: string | null | undefined, fallback: string): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : fallback;
}

function hasStepTemplate(stepType: string | null | undefined): boolean {
  return stepType != null && Object.hasOwn(STEP_TEMPLATES, stepType);
}

/** `revoked` is not a dunning message: the customer told their bank to stop, so it offers a choice and asks for no
 *  money. */
function bodyFor(input: TemplateEmailInput): string {
  const { merchantName, amountFormatted, updateUrl } = input;
  const sign = `<p>Thanks,<br />${merchantName}</p>`;

  switch (input.declineCategory) {
    case "expired":
      return [
        `<p>Your card on file has expired, so we could not collect ${amountFormatted}.</p>`,
        `<p>Retrying will not help until the card is replaced. You can settle it by adding a new card.</p>`,
        button(updateUrl, "Add a New Card"),
        sign,
      ].join("");

    case "fraud":
      return [
        `<p>Your bank declined our charge of ${amountFormatted} and flagged it for review. This is routine on recurring payments and does not mean anything is wrong with your account.</p>`,
        `<p>We will not keep retrying the same card, because repeated attempts make banks more likely to keep blocking it. You can approve the charge with your bank, or use a different card.</p>`,
        button(updateUrl, "Use a Different Card"),
        sign,
      ].join("");

    case "network":
      return [
        `<p>Your payment of ${amountFormatted} did not go through because of a connection problem between us and your bank, not because of anything on your side.</p>`,
        `<p>We will keep trying, or you can use a different card.</p>`,
        button(updateUrl, "Use a Different Card"),
        sign,
      ].join("");

    case "revoked":
      return [
        `<p>Your bank tells us the authorization for this payment has been withdrawn, so we will not attempt any further charges. The outstanding amount is ${amountFormatted}.</p>`,
        `<p>If that was deliberate there is nothing more to do. If it was not, you can add a new payment method to carry on.</p>`,
        button(updateUrl, "Add a Payment Method"),
        sign,
      ].join("");

    // The engine will not guess a cause, so neither does the copy.
    case "unknown":
      return [
        `<p>Your payment of ${amountFormatted} was declined. Your bank did not tell us why, so we cannot say whether it is worth retrying.</p>`,
        `<p>The reliable fix is to update your payment method.</p>`,
        button(updateUrl),
        sign,
      ].join("");

    // soft, and any category added later.
    default:
      return [
        `<p>Your payment of ${amountFormatted} did not go through. Your bank declined it, which usually means a temporary hold rather than a problem with your account.</p>`,
        `<p>We will try again automatically. If you would rather sort it now, you can update your payment method.</p>`,
        button(updateUrl),
        sign,
      ].join("");
  }
}

/** As HTML. */
function amountHtml(input: Pick<TemplateEmailInput, "amountFormatted" | "purchase">): string {
  const amount = escapeHtml(input.amountFormatted);
  return input.purchase ? `${amount} for ${escapeHtml(input.purchase)}` : amount;
}

function subjectFor(input: TemplateEmailInput): string {
  switch (input.declineCategory) {
    case "expired":
      return "Your card has expired";
    case "fraud":
      return "Your bank blocked a payment";
    case "network":
      return "We could not reach your bank";
    case "revoked":
      return "Your payment authorization was withdrawn";
    default:
      return `A payment issue with ${input.merchantName}`;
  }
}

/** The one email for a payment Foxhound never retries. `paragraphs` are already HTML. */
function didNotGoThrough(
  input: TemplateEmailInput,
  buttonLabel: string,
  paragraphs: string[],
): EmailCopy {
  return {
    subject: `Your payment to ${input.merchantName} did not go through`,
    bodyHtml: [
      `<p>Hi ${escapeHtml(orFallback(input.customerName, "there"))},</p>`,
      ...paragraphs.map((p) => `<p>${p}</p>`),
      button(input.updateUrl, buttonLabel),
      `<p>Thanks,<br />${escapeHtml(input.merchantName)}</p>`,
    ].join(""),
  };
}

/** Pure, so it cannot fail the way the generation it backs up fails. */
export function buildTemplateEmail(input: TemplateEmailInput): EmailCopy {
  // Hand-paid: nothing is retried and no card is on file, so every step asks to pay the invoice.
  if (input.declineCategory === HAND_PAID_COPY) {
    return didNotGoThrough(input, "Pay Invoice", [
      `The card you used to pay your invoice of ${amountHtml(input)} was declined, so the invoice is still open.`,
      `You can pay it with another card or payment method.`,
    ]);
  }
  if (input.declineCategory === ONE_TIME_COPY) {
    return didNotGoThrough(input, "Finish Your Payment", [
      `Your payment of ${amountHtml(input)} to ${escapeHtml(input.merchantName)} did not go through, so you have not been charged.`,
      `You can still finish it with the button below. If you have already paid another way, you can ignore this email.`,
    ]);
  }
  if (hasStepTemplate(input.stepType)) {
    const template = STEP_TEMPLATES[input.stepType as string];
    const vars: StepTemplateVars = {
      customerName: escapeHtml(orFallback(input.customerName, "there")),
      amount: amountHtml(input),
      senderName: escapeHtml(orFallback(input.senderName, "Support")),
      updateUrl: input.updateUrl,
    };
    return input.unpaidSince
      ? { subject: STILL_UNPAID.subject, bodyHtml: STILL_UNPAID.body(vars, input.unpaidSince) }
      : { subject: template.subject, bodyHtml: template.body(vars) };
  }
  return {
    subject: subjectFor(input),
    bodyHtml: bodyFor({
      ...input,
      merchantName: escapeHtml(input.merchantName),
      amountFormatted: amountHtml(input),
    }),
  };
}
