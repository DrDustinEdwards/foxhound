// Fill-in dunning emails for the decline categories the recovery engine already schedules.
// The days come from RECOVERY_SCHEDULES. The sentences are templates for a merchant to copy.
// They are not the paid generator (app/lib/recovery/email-generation.ts) and not its fallback
// copy (app/lib/recovery/email-template.ts).

import type { DeclineCategory } from "~/lib/constants";
import { CATEGORY_LABEL, CATEGORY_ORDER } from "~/lib/decline-codes/codes";
import { isEmailStep, isRetryStep, RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";

export const DUNNING_TONES = ["plain", "warm", "direct"] as const;
export type DunningTone = (typeof DUNNING_TONES)[number];

export const DUNNING_TONE_LABEL: Record<DunningTone, string> = {
  plain: "Plain",
  warm: "Warm",
  direct: "Direct",
};

interface DunningEmail {
  id: string;
  when: string;
  subject: string;
  body: string;
}

export interface DunningSequence {
  category: DeclineCategory;
  categoryLabel: string;
  tone: DunningTone;
  note: string;
  emails: DunningEmail[];
}

function dunningTone(value: string): DunningTone {
  return (DUNNING_TONES as readonly string[]).includes(value) ? (value as DunningTone) : "plain";
}

function dunningCategory(value: string): DeclineCategory {
  return (CATEGORY_ORDER as readonly string[]).includes(value)
    ? (value as DeclineCategory)
    : "soft";
}

function companyOf(company: string): string {
  const trimmed = company.trim();
  return trimmed || "[company name]";
}

/** The schedule's day name (`email_day3` is Day 3), with the hour offset when that name is not the same number of days. */
function whenLabel(stepType: string, offsetHours: number): string {
  const day = /^email_day(\d+)$/.exec(stepType);
  const name = day ? `Day ${day[1]}` : "One email";
  const namedHours = day ? Number(day[1]) * 24 : null;
  if (namedHours === offsetHours) return name;
  const hours = offsetHours === 1 ? "1 hour" : `${offsetHours} hours`;
  return `${name} (${hours})`;
}

function cadenceNote(category: DeclineCategory): string {
  const steps = RECOVERY_SCHEDULES[category];
  const retries = steps.filter((s) => isRetryStep(s.stepType)).length;
  const emails = steps.filter((s) => isEmailStep(s.stepType)).length;
  if (category === "expired") {
    return `The emails ask for a new card. A later retry runs only after the card number or the expiry has changed. An unchanged expired card is not charged again. There are ${emails} emails below.`;
  }
  if (category === "revoked") {
    return "This category sends one email and does not retry. Stripe's public next step is that the customer contacts their bank. The email does not say they revoked a charge.";
  }
  if (category === "fraud") {
    return `This category does not tell the customer why the payment was declined. The ${emails} emails read as a generic failed payment with a card update link. Stripe says not to report a fraud, lost, or stolen reason.`;
  }
  if (retries === 0) {
    return `This category does not retry the same card. The sequence is ${emails} ${emails === 1 ? "email" : "emails"}. The email does not guess a cause.`;
  }
  return `Foxhound retries this kind of decline ${retries} ${retries === 1 ? "time" : "times"} and sends ${emails} emails. Cancel the emails still to go once a retry collects the payment.`;
}

function situation(category: DeclineCategory, company: string): string {
  switch (category) {
    case "network":
      return `A payment to ${company} did not go through because the connection to your bank failed. The card may be fine.`;
    case "expired":
      return `The card ${company} has on file has expired, so the payment could not be collected. Charging that same card again will not clear it.`;
    case "revoked":
      return `A payment to ${company} did not go through. If you need the reason, contact your bank.`;
    case "soft":
    case "fraud":
    case "unknown":
      return `A payment to ${company} did not go through.`;
  }
}

type Stage = "first" | "middle" | "last";

function ask(category: DeclineCategory, tone: DunningTone, stage: Stage): string {
  if (category === "revoked") {
    return "If you want to pay with a different card, it is here: [update link].";
  }
  if (category === "network" && stage === "first") {
    return tone === "direct"
      ? "You can leave it, or update the card here: [update link]."
      : "You may not need to do anything. If you would rather use a different card, it is here: [update link].";
  }
  if (tone === "direct") return "Update the card: [update link].";
  if (tone === "warm")
    return "When you have a minute, the card can be updated here: [update link].";
  return "You can update the card here: [update link].";
}

/** The line under the greeting in each follow-up, in order. The last email always takes the last line. */
const FOLLOW_UPS: Record<DunningTone, string[]> = {
  warm: [
    "A note to follow the earlier one.",
    "This payment is still open.",
    "I wanted to check on this once more.",
    "This is the last note about this payment.",
  ],
  direct: [
    "Following up on the earlier note.",
    "This payment is still open.",
    "The payment has not gone through yet.",
    "This is the last note about this payment.",
  ],
  plain: [
    "This follows the earlier note about the same payment.",
    "This payment is still open.",
    "The payment has not gone through yet.",
    "This is the last note about this payment.",
  ],
};

function opening(tone: DunningTone, stage: Stage, followUp: number): string {
  const hello = tone === "direct" ? "Hi [customer name]." : "Hi [customer name],";
  if (stage === "first") return hello;
  const lines = FOLLOW_UPS[tone];
  const line = stage === "last" ? lines.at(-1) : lines[Math.min(followUp, lines.length - 2)];
  return `${hello}\n\n${line}`;
}

function subjectFor(
  category: DeclineCategory,
  tone: DunningTone,
  company: string,
  stage: Stage,
): string {
  if (stage === "last") {
    if (tone === "direct") return `Last note: payment to ${company}`;
    if (tone === "warm") return `One last note about your payment to ${company}`;
    return `Last note about a payment to ${company}`;
  }
  if (stage !== "first") {
    if (tone === "direct") return `Still open: payment to ${company}`;
    if (tone === "warm") return `Checking in on your payment to ${company}`;
    return `Following up on a payment to ${company}`;
  }
  switch (category) {
    case "expired":
      return `Card on file at ${company} has expired`;
    case "fraud":
    case "unknown":
    case "revoked":
      return `Payment to ${company} did not go through`;
    case "network":
      return `Payment to ${company} did not reach your bank`;
    case "soft":
      return tone === "warm"
        ? `A payment to ${company} needs a look`
        : `Payment to ${company} did not go through`;
  }
}

function bodyFor(
  category: DeclineCategory,
  tone: DunningTone,
  company: string,
  stage: Stage,
  followUp: number,
): string {
  const lines = [
    opening(tone, stage, followUp),
    "",
    situation(category, company),
    "The amount is [amount].",
    "",
    ask(category, tone, stage),
    "",
    company,
  ];
  return lines.join("\n");
}

export function dunningInputFromForm(data: FormData): {
  company: string;
  tone: string;
  category: string;
} {
  return {
    company: String(data.get("company") ?? ""),
    tone: String(data.get("tone") ?? ""),
    category: String(data.get("category") ?? ""),
  };
}

/** Subject line plus body, which is what Copy email puts on the clipboard. */
export function dunningEmailText(email: { subject: string; body: string }): string {
  return `Subject: ${email.subject}\n\n${email.body}`;
}

/** The cadence note and the line about tokens that sits under it, in the React form and its island. */
export function dunningNoteLine(note: string): string {
  return `${note} Tokens in brackets stay for you to replace. [update link] is the page where the customer enters a card.`;
}

/** Email steps only, on the days the recovery schedule already uses for this category. */
export function dunningSequence(input: {
  company: string;
  tone: string;
  category: string;
}): DunningSequence {
  const category = dunningCategory(input.category);
  const tone = dunningTone(input.tone);
  const company = companyOf(input.company);
  const emails = RECOVERY_SCHEDULES[category].filter((step) => isEmailStep(step.stepType));
  return {
    category,
    categoryLabel: CATEGORY_LABEL[category],
    tone,
    note: cadenceNote(category),
    emails: emails.map((step, index) => {
      const stage = index === 0 ? "first" : index === emails.length - 1 ? "last" : "middle";
      return {
        id: step.stepType,
        when: whenLabel(step.stepType, step.offsetHours),
        subject: subjectFor(category, tone, company, stage),
        body: bodyFor(category, tone, company, stage, index - 1),
      };
    }),
  };
}
