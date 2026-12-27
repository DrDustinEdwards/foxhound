import {
  DISPUTE_FEE_PERCENT,
  RECOVERY_FEE_PERCENT,
  DISPUTE_FEE_CAP_LABEL,
} from "~/lib/billing/page";
import { EMAIL_ENGAGEMENT_WINDOW_DAYS, RECOVERY_MATURITY_DAYS } from "~/lib/constants";
import { DECLINE_CATEGORY_COUNT, RECOVERY_SEQUENCE_DAYS } from "~/lib/marketing/decline-categories";

import type { ProductKey } from "./products";
import { HUB_COPY } from "./products-hub";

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
    description: HUB_COPY.audit.description,
    features: [
      "Failed invoices",
      "Failed one-time payments",
      "Expiring cards",
      "Open disputes",
      "Business health",
      "No account required",
    ],
  },
  {
    id: "recovery",
    name: "Recovery",
    price: `${RECOVERY_FEE_PERCENT}%`,
    priceLabel: "of what Foxhound recovers",
    description: HUB_COPY.recovery.description,
    features: [
      "A silent retry before any email where the decline allows one",
      `Sequences of up to ${RECOVERY_SEQUENCE_DAYS} days for ${DECLINE_CATEGORY_COUNT} decline categories`,
      "No fee on a payment that Stripe recovers",
      `No fee until a recovery has held for ${RECOVERY_MATURITY_DAYS} days`,
      "No monthly fee",
    ],
  },
  {
    id: "disputes",
    name: "Disputes",
    price: `${DISPUTE_FEE_PERCENT}%`,
    priceLabel: `of won disputes, capped at ${DISPUTE_FEE_CAP_LABEL} each`,
    description: HUB_COPY.disputes.description,
    features: [
      "Evidence drafted from your Stripe history",
      "Recovery emails included as evidence",
      "Nothing is submitted without your approval",
      "Auto-submit before the deadline is off until you turn it on",
      "No fee on a dispute you lose",
    ],
  },
  {
    id: "intelligence",
    name: "Intelligence",
    price: "Free",
    description: HUB_COPY.intelligence.description,
    features: [
      "MRR, movements, churn, and cohorts",
      "Churn risk and alerts",
      "A nightly summary in plain English",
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
    question: "Is There a Free Trial?",
    answer:
      "The Audit is always free and needs no account. Recovery and Disputes need no trial. They charge only on results. You pay nothing if Foxhound recovers nothing.",
  },
  {
    question: 'What Counts as a "Recovered" Payment?',
    answer: `A payment is recovered when Foxhound work came before it. That means a scheduled retry succeeded, the customer clicked or otherwise engaged with a recovery email, or the customer updated the card on a Foxhound page. The same rule covers every kind of failed payment. A customer who pays without any of that is free. A click counts only within ${EMAIL_ENGAGEMENT_WINDOW_DAYS} days before the payment. A click that looks automated, such as a mail scanner following links, is shown on the ledger and never billed. A payment that Stripe Smart Retries recover is recorded as free.`,
  },
  {
    question: "When Am I Actually Billed?",
    answer: `Foxhound bills once a month. Each bill covers recoveries you have held for ${RECOVERY_MATURITY_DAYS} or more days. No recovery is billed before then.`,
  },
  {
    question: "Can I Use Multiple Products Together?",
    answer:
      "Yes. Each product works alone and has its own price. Recovery email history goes into Disputes evidence when you use both.",
  },
];

export const PRICING_META_DESCRIPTION = `Pay when Foxhound recovers. Nothing is billed until you have held a recovery for ${RECOVERY_MATURITY_DAYS} days.`;
