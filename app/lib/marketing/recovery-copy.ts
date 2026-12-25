import { AUDIT_ACCESS_CHIP } from "~/lib/marketing/audit-access";
import { RECOVERY_FEE_PERCENT } from "~/lib/billing/page";
import {
  EXPIRING_CARD_DAYS_AHEAD,
  RECOVERY_MATURITY_DAYS,
  type DeclineCategory,
} from "~/lib/constants";
import { WIN_BACK_SCHEDULE } from "~/lib/recovery/schedule";

import {
  countWord,
  DECLINE_CATEGORY_COUNT,
  DECLINE_CATEGORY_COUNT_WORD,
  DECLINE_CATEGORY_COUNT_WORD_LOWER,
  DECLINE_CATEGORY_PHRASE,
  DISTINCT_SEQUENCE_COUNT,
  RECOVERY_SEQUENCE_DAYS,
} from "./decline-categories";

// The /product/recovery copy. Every product fact is read from the engine, never typed: the category count and names from
// RECOVERY_SCHEDULES, the sequence length from its longest schedule, the fee from RECOVERY_FEE_PERCENT, the win-back steps and
// span from WIN_BACK_SCHEDULE, the expiring-card window from EXPIRING_CARD_DAYS_AHEAD. Where a sentence would claim more than
// Foxhound does, the reason is beside the string.

const pct = `${RECOVERY_FEE_PERCENT}%`;

const WINBACK_STEPS = WIN_BACK_SCHEDULE.length;
const WINBACK_DAYS = Math.round(WIN_BACK_SCHEDULE[WIN_BACK_SCHEDULE.length - 1].offsetHours / 24);

/** The short word on each category's pill. A Record over DeclineCategory, so a new category does not compile until it has its word. */
export const CATEGORY_PILL_WORDS: Record<DeclineCategory, string> = {
  soft: "Soft",
  network: "Network",
  expired: "Expired",
  fraud: "Fraud",
  revoked: "Revoked",
  unknown: "Unclassified",
};

export const RECOVERY_META_DESCRIPTION = `Foxhound retries failed Stripe payments and emails the customer for up to ${RECOVERY_SEQUENCE_DAYS} days. You pay ${pct} of what it recovers.`;

export const RECOVERY_HERO = {
  // Foxhound bills only the recoveries it attributes to its own action; Stripe-baseline recoveries are free (PRICING.md; app/lib/billing/billable-predicates.ts).
  headline: "Recover failed Stripe payments",
  sub: `Foxhound retries the card and sends AI-written emails for up to ${RECOVERY_SEQUENCE_DAYS} days. ${DECLINE_CATEGORY_COUNT_WORD} decline categories run on ${countWord(DISTINCT_SEQUENCE_COUNT).toLowerCase()} schedules. You pay only when Foxhound recovers a payment.`,
  pricing: `${pct} of Foxhound-attributed recoveries · No monthly fee · Invoiced monthly`,
};

export const RECOVERY_STEPS = [
  {
    title: "Payment fails on Stripe",
    body: `Foxhound hears about the failure from Stripe within seconds. A failed subscription or invoice payment is sorted into one of ${DECLINE_CATEGORY_COUNT_WORD_LOWER} categories: ${DECLINE_CATEGORY_PHRASE}. A failed one-time payment gets up to three emails with a link to finish paying.`,
  },
  {
    title: "Foxhound starts a sequence",
    // Foxhound retries silently before the first email where the decline allows a retry (APPROVED-DIFFERENCES, "Silent retry comes
    // before the first email"), and its step timings are fixed offsets with no card-network timing behind them (app/lib/constants.ts).
    body: `A silent retry runs first where the decline allows one. AI-written emails follow. Each retry charges the card through Stripe. The sequence runs for up to ${RECOVERY_SEQUENCE_DAYS} days.`,
  },
  {
    title: `You pay ${pct} of what Foxhound recovers`,
    // Foxhound invoices only attributed recoveries, and only once each has held for the maturity window (PRICING.md).
    body: `Each month Foxhound invoices ${pct} of the recoveries it made that have held for ${RECOVERY_MATURITY_DAYS} days. A sequence that recovers nothing costs nothing.`,
  },
];

export const RECOVERY_SECTION_LABEL = "What you see after connecting";

export const RECOVERY_BLOCKS = {
  categories: {
    title: "The sequence for each decline category",
    bodyBefore: "Stripe runs",
    linkText: "Smart Retries",
    linkHref: "https://docs.stripe.com/billing/revenue-recovery/smart-retries",
    // A soft decline's retries are not timed to card network windows, so no line says they are.
    bodyAfter: `on failed subscription payments. Foxhound sorts every decline code into a category and runs the schedule for that category. A fraud decline gets no retries. An expired card gets emails about updating the card. A soft decline gets a silent retry first and then emails and more retries.`,
  },
  dashboard: {
    title: "The recovery dashboard",
    // The dashboard's own labels: Recovered (30d), Currently at risk, Recovery rate, Foxhound-attributed revenue.
    body: "The dashboard shows recovered revenue, revenue at risk, the recovery rate, and the fee. Recent failed payments appear with their progress. Each step shows its scheduled time and its result. Every sent email has a preview.",
  },
  payments: {
    title: "Your failed payments",
    body: "Every failed payment appears in one table. Each row shows the customer, amount, decline category, progress, and status. You can search the table and export it to CSV.",
  },
};

export const RECOVERY_PRICING = {
  price: pct,
  priceLabel: "of Foxhound-attributed recoveries, invoiced monthly",
  points: [
    "No monthly fee",
    `Up to ${RECOVERY_SEQUENCE_DAYS}-day sequences across ${DECLINE_CATEGORY_COUNT} decline categories`,
    // passesQualityGate (app/lib/recovery/email-generation.ts) is a deterministic brand-voice check, not an AI audit.
    "AI-written emails that pass a quality check",
    "Retry timing per decline category",
    "One-time payments get up to three emails and no retries",
    `Win-back sequences on cancellation (${WINBACK_STEPS} steps over ${WINBACK_DAYS} days)`,
    `Expiring card alerts (daily, ${EXPIRING_CARD_DAYS_AHEAD}-day window)`,
    "Open and click tracking per email step",
    // A custom email body override per step is left out: the email body editor is not built (APPROVED-DIFFERENCES, "confirmed").
    "Unlimited Stripe accounts at the same per-account rate",
  ],
};

export const RECOVERY_FAQS = [
  {
    question: "Which failed payments does Foxhound recover?",
    // The four kinds in app/lib/recovery/payment-kind.ts; /docs/recovery has the rules for one-time payments.
    answer:
      "Four kinds. Foxhound retries the card for subscriptions and invoices that Stripe charges automatically. Invoices paid by hand, Checkout and Payment Link payments, and other one-time payments get up to three emails with a link to finish paying. A payment with no customer email gets no email. The fee is the same for all four.",
  },
  {
    question: "What counts as a recovered payment?",
    answer:
      "A payment is recovered when it is paid after a Foxhound retry or email. Foxhound tracks which step did it. A payment that Stripe Smart Retries recover is not counted and is not billed.",
  },
  {
    question: "What happens if a customer replies to a recovery email?",
    // The Reply-To is the connection's reply_to_email (Settings, Email; due-steps.ts and send.ts), not the notification email; with
    // none set a reply goes to the From address.
    answer:
      "Replies go to the reply-to address in your Foxhound settings. Until you set one, replies go to the address in the From line.",
  },
  {
    question: "Can I pause or cancel a sequence?",
    // The payment detail page offers Stop recovery, Trigger next step now, Mark as recovered and Resend last email; no pause, resume or step override.
    answer:
      "You can stop one. The payment page lets you stop recovery on any active sequence. It also lets you run the next step now.",
  },
];

export const RECOVERY_BOTTOM_CTA = {
  title: "See what is still unpaid",
  sub: `The free audit shows your failed invoices and failed one-time payments. It estimates what recovery would return. ${AUDIT_ACCESS_CHIP}.`,
};
