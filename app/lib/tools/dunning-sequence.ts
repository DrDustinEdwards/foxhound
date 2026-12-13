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

function whenLabel(offsetHours: number): string {
  if (offsetHours < 24) return "Same day";
  const days = Math.round(offsetHours / 24);
  return days === 1 ? "Day 1" : `Day ${days}`;
}

function cadenceNote(category: DeclineCategory): string {
  const steps = RECOVERY_SCHEDULES[category];
  const retries = steps.filter((s) => isRetryStep(s.stepType)).length;
  const emails = steps.filter((s) => isEmailStep(s.stepType)).length;
  if (category === "revoked") {
    return "This category sends one email and does not retry. The customer withdrew authorization, so the note offers a choice and does not ask for payment again.";
  }
  if (retries === 0) {
    return `This category does not retry the same card. The sequence is ${emails} ${emails === 1 ? "email" : "emails"}.`;
  }
  return `This category runs ${retries} silent ${retries === 1 ? "retry" : "retries"} before or between the emails. The ${emails} emails are below. A retry that collects the payment should cancel any email that has not gone out yet.`;
}

function situation(category: DeclineCategory, company: string): string {
  switch (category) {
    case "soft":
      return `Your bank declined a payment to ${company}. That is often a temporary hold, not a closed account.`;
    case "network":
      return `A payment to ${company} did not go through because the connection to your bank failed. Nothing was wrong with the card itself.`;
    case "expired":
      return `The card ${company} has on file has expired, so the payment could not be collected. Charging that same card again will not clear it.`;
    case "fraud":
      return `Your bank stopped a payment to ${company} and flagged it. ${company} will not keep charging that card.`;
    case "revoked":
      return `Your bank says the authorization for payments to ${company} was withdrawn, so no further charge will be attempted.`;
    case "unknown":
      return `A payment to ${company} was declined. The bank did not say why, so there is no safe retry of the same card to wait on.`;
  }
}

function ask(
  category: DeclineCategory,
  tone: DunningTone,
  stage: "first" | "middle" | "last",
): string {
  if (category === "revoked") {
    return "If you meant to stop, you do not need to do anything. If you did not, you can add a new card here: [update link].";
  }
  if (category === "network" && stage === "first") {
    return tone === "direct"
      ? "You can leave it, or update the card here: [update link]."
      : "You may not need to do anything. If you would rather use a different card, it is here: [update link].";
  }
  if (category === "fraud") {
    return "You can confirm the charge with your bank, or pay with a different card: [update link].";
  }
  if (tone === "direct") return "Update the card: [update link].";
  if (tone === "warm")
    return "When you have a minute, the card can be updated here: [update link].";
  return "You can update the card here: [update link].";
}

function opening(tone: DunningTone, stage: "first" | "middle" | "last"): string {
  const hello = tone === "direct" ? "Hi [customer name]." : "Hi [customer name],";
  if (stage === "first") return hello;
  if (tone === "warm") return `${hello}\n\nA note to follow the earlier one.`;
  if (tone === "direct") return `${hello}\n\nFollowing up on the earlier note.`;
  return `${hello}\n\nThis follows the earlier note about the same payment.`;
}

function subjectFor(
  category: DeclineCategory,
  tone: DunningTone,
  company: string,
  stage: "first" | "middle" | "last",
): string {
  if (stage !== "first") {
    if (tone === "direct") return `Still open: payment to ${company}`;
    if (tone === "warm") return `Checking in on your payment to ${company}`;
    return `Following up on a payment to ${company}`;
  }
  switch (category) {
    case "expired":
      return `Card on file at ${company} has expired`;
    case "fraud":
      return `Bank stopped a payment to ${company}`;
    case "network":
      return `Payment to ${company} did not reach your bank`;
    case "revoked":
      return `Authorization for ${company} was withdrawn`;
    case "unknown":
      return `Payment to ${company} was declined`;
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
  stage: "first" | "middle" | "last",
): string {
  const lines = [
    opening(tone, stage),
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
        when: whenLabel(step.offsetHours),
        subject: subjectFor(category, tone, company, stage),
        body: bodyFor(category, tone, company, stage),
      };
    }),
  };
}
