import {
  DISPUTE_FEE_PERCENT,
  RECOVERY_FEE_PERCENT,
  DISPUTE_FEE_CAP_LABEL,
} from "~/lib/billing/page";
import { EMAIL_ENGAGEMENT_WINDOW_DAYS, RECOVERY_MATURITY_DAYS } from "~/lib/constants";
import {
  DECLINE_CATEGORY_COUNT,
  DECLINE_CATEGORY_COUNT_WORD,
  countWord,
  DISTINCT_SEQUENCE_COUNT,
  RECOVERY_SEQUENCE_DAYS,
} from "~/lib/marketing/decline-categories";

import type { ProductKey } from "./products";

// /pricing's card, FAQ and meta copy, out of the route so tests can import it. Every number is read from the engine
// constants, never typed (the Recovery bullet reads DECLINE_CATEGORY_COUNT, as the card description does).

export interface PricingCard {
  id: ProductKey;
  name: string;
  price: string;
  priceLabel?: string;
  description: string;
  features: string[];
}

// Audit first: the free, no-signup entry point.
/** Intelligence is free on every account, in the words every page uses (here, the home page and /product/intelligence). */
export const INTELLIGENCE_FREE_SENTENCE =
  "Intelligence is free for every Foxhound account. There is nothing to subscribe to.";

export const PRICING_CARDS: PricingCard[] = [
  {
    id: "audit",
    name: "Audit",
    price: "Free",
    description:
      "Full Stripe diagnostic. Failed invoices, failed one-time payments, expiring cards, open disputes, and business health. No account required.",
    features: [
      "Failed invoice analysis",
      "Failed one-time payment analysis",
      "Expiring cards timeline",
      "Open dispute summary",
      "Business health metrics",
      "No signup required",
    ],
  },
  {
    id: "recovery",
    name: "Recovery",
    price: `${RECOVERY_FEE_PERCENT}%`,
    priceLabel: "of Foxhound-attributed recoveries",
    description: `AI-written emails and silent retries for up to ${RECOVERY_SEQUENCE_DAYS} days. ${DECLINE_CATEGORY_COUNT_WORD} decline categories run on ${countWord(DISTINCT_SEQUENCE_COUNT).toLowerCase()} schedules.`,
    features: [
      "Silent retry before any customer email where the decline allows one",
      `Up to ${RECOVERY_SEQUENCE_DAYS}-day sequences across ${DECLINE_CATEGORY_COUNT} decline categories`,
      "Payments that Stripe recovers without Foxhound are free",
      `No fee until you have held the recovery ${RECOVERY_MATURITY_DAYS} days`,
      "Card-update link in subscription and invoice emails",
      "Open and click tracking",
      "No monthly fee",
    ],
  },
  {
    id: "disputes",
    name: "Disputes",
    price: `${DISPUTE_FEE_PERCENT}%`,
    priceLabel: `of won disputes, capped at ${DISPUTE_FEE_CAP_LABEL}`,
    description:
      "Evidence drafted from your Stripe data and recovery history. You approve each submission before it reaches Stripe.",
    features: [
      "Evidence drafted from transaction history",
      "Recovery email history included",
      "You approve before anything is submitted",
      "Auto-submit before the deadline (off until you turn it on)",
      `${DISPUTE_FEE_PERCENT}% only when Foxhound wins (capped at ${DISPUTE_FEE_CAP_LABEL})`,
    ],
  },
  {
    id: "intelligence",
    name: "Intelligence",
    price: "Free",
    description: `Churn risk scores and MRR trends for your Stripe customers. ${INTELLIGENCE_FREE_SENTENCE}`,
    features: [
      "MRR, movements, churn, and cohorts",
      "Health scores, churn risk, alerts, and a nightly plain-English summary",
      // No bullet says health signals feed Recovery or Disputes: retries and emails follow the decline category alone, dispute
      // triage reads no health signal, and the one timing Intelligence changes, win-back step 1, is a delay (winback-copy.ts).
      "Free on every account",
    ],
  },
];

export interface PricingFaq {
  question: string;
  answer: string;
}

export const PRICING_FAQS: PricingFaq[] = [
  {
    question: "Is there a free trial?",
    answer:
      "The Audit is always free and needs no account. Recovery and Disputes need no trial. They charge only on results. You pay nothing if Foxhound recovers nothing.",
  },
  {
    question: 'What counts as a "recovered" payment?',
    answer: `A payment is recovered when Foxhound work came before it. That means a scheduled retry succeeded, the customer clicked or otherwise engaged with a recovery email, or the customer updated the card on a Foxhound page. The same rule covers every kind of failed payment. A customer who pays without any of that is free. A click counts only within ${EMAIL_ENGAGEMENT_WINDOW_DAYS} days before the payment. A click that looks automated, such as a mail scanner following links, is shown on the ledger and never billed. A payment that Stripe Smart Retries recover is recorded as free.`,
  },
  {
    question: "When am I actually billed?",
    answer: `Foxhound bills once a month. Each bill covers recoveries you have held for ${RECOVERY_MATURITY_DAYS} or more days. No recovery is billed before then.`,
  },
  {
    question: "Can I use multiple products together?",
    answer:
      "Yes. Each product works alone and has its own price. Recovery email history goes into Disputes evidence when you use both.",
  },
];

export const PRICING_META_DESCRIPTION = `Pay when Foxhound recovers. Payments that Stripe recovers without Foxhound are free. Nothing is billed until you have held a recovery for ${RECOVERY_MATURITY_DAYS} days.`;
