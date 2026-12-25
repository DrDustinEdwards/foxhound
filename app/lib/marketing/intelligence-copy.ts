import { formatCount } from "@drdustinedwards/site-helpers/text";
import { INTELLIGENCE_MAX_CUSTOMERS_SCANNED, INTELLIGENCE_NARRATIVE_TOP_N } from "~/lib/constants";
import {
  HEALTH_SCORE_BASELINE,
  HEALTH_SIGNAL_LABELS,
  type HealthSignal,
} from "~/lib/intelligence/risk";
import { countWord } from "~/lib/marketing/decline-categories";
import { INTELLIGENCE_FREE_SENTENCE } from "~/lib/marketing/pricing-copy";
import { INTELLIGENCE_WINBACK_SENTENCE } from "~/lib/marketing/winback-copy";
import { listText } from "capsomer/behavior/hooks";

// The /product/intelligence copy. Every product fact is read from Foxhound's engine, never typed: the score's signals and
// baseline from risk.ts, the customer cap from INTELLIGENCE_MAX_CUSTOMERS_SCANNED, the narrative's reach from
// INTELLIGENCE_NARRATIVE_TOP_N, the decline categories from RECOVERY_SCHEDULES. Where a sentence would claim more than the
// engine does, the reason is beside the string. The recurring ones: the score moves from a baseline with six signals
// (risk.ts); recommended actions are four rules (recommend.ts) and none changes a sequence's timing; MRR snapshots and
// scores are daily; Intelligence changes no failed-payment retry or email and computes no dispute triage, though it
// delays the first win-back email (winback-copy.ts); Intelligence is free on every account (INTELLIGENCE_FREE_SENTENCE);
// the narrative is a template with no model call, so no line says AI.

const customerCap = formatCount(INTELLIGENCE_MAX_CUSTOMERS_SCANNED);
const labels: string[] = Object.values(HEALTH_SIGNAL_LABELS);
const signalCount = countWord(labels.length);
const signalList = listText(labels);

/** Each signal as the score FAQ explains it, keyed by the engine's signals, so a new signal does not compile until its words are written. */
const SIGNAL_EXPLAINED: Record<HealthSignal, (label: string) => string> = {
  payment_latency: (l) => `${l} (payments drifting later or earlier against their due date)`,
  billing_volatility: (l) =>
    `${l} (plan, interval, and seat changes on record, and a scheduled cancellation, paused billing, or downgrade as Stripe reports it)`,
  refunds_disputes: (l) => `${l} on record`,
  recovery_engagement: (l) => `${l} (whether the customer engaged with recovery emails)`,
  tenure: (l) => l,
  payment_method: (l) => `${l} (a prepaid card on the latest failed payment)`,
};
const signalsExplained = listText(
  (Object.keys(HEALTH_SIGNAL_LABELS) as HealthSignal[]).map((k) =>
    SIGNAL_EXPLAINED[k](HEALTH_SIGNAL_LABELS[k]),
  ),
);

export const INTELLIGENCE_META_DESCRIPTION =
  "Churn risk scores and MRR trends for your Stripe customers. Free on every Foxhound account.";

export const INTELLIGENCE_HERO = {
  headline: "Churn risk scores for your Stripe customers",
  // The signals are risk.ts's and the rules produce four actions; the price is free and the pricing line says so.
  sub: `Each customer gets a health score from 0 to 100. The score comes from ${signalList}. Foxhound recommends one of four actions. MRR, NRR, and churn rate update daily.`,
  pricing: "Free · No subscription · Account-wide",
};

export const INTELLIGENCE_STEPS = [
  {
    title: "Intelligence scores every customer nightly",
    // Foxhound's signals are risk.ts's, a sync reads up to INTELLIGENCE_MAX_CUSTOMERS_SCANNED customers, and the narrative
    // assesses the INTELLIGENCE_NARRATIVE_TOP_N most at risk (narrativeFactsFor), from a template, not a model (narrative.ts).
    body: `${signalCount} signals combine into a health score from 0 to 100: ${signalList}. Every customer Foxhound reads from Stripe gets one, up to ${customerCap} per account. Each night Foxhound writes a plain-English assessment for the ${INTELLIGENCE_NARRATIVE_TOP_N} customers most at risk.`,
  },
  {
    // Four actions are recommend.ts's; the two that ask for you are the Recommendations page's sections (app/routes/app/intelligence/recommendations.tsx).
    title: "Foxhound recommends one of four actions",
    body: "Personal outreach is recommended for a high-value customer showing risk. Other customers stay on the automated flow. High-value customers are flagged to watch closely.",
  },
  {
    // intelligence-sync runs daily, and the dashboard sums movement by week.
    title: "MRR data updates daily",
    body: "Foxhound tracks new, expansion, reactivation, contraction, and churn MRR week by week. NRR and GRR come from your Stripe subscription data. You enter nothing by hand.",
  },
];

export const INTELLIGENCE_SECTION_LABEL = "What you see after connecting";

/** The three feature blocks. The first takes the preview's active-customer figure. */
export function intelligenceBlocks(activeCustomers: string) {
  return {
    dashboard: {
      title: "MRR trends and plan breakdown",
      // The narrative is on the dashboard, not the weekly digest; no plan is named because a merchant's plans are their own.
      body: `MRR is tracked across ${activeCustomers} active customers and broken down by plan. A monthly narrative on the dashboard says what happened and what to watch. The change in MRR since yesterday shows on every load.`,
    },
    score: {
      // The score ranks; the recommended action comes from the recommend.ts rules, not from the score.
      title: "Customer health scores",
      // On the customer page each signal that moved the score is listed with its points (customer.tsx).
      body: `The health score comes from ${signalCount.toLowerCase()} signals: ${signalList}. Every signal that moved the score is shown with its points. Customers are sorted with the lowest score first.`,
    },
    churn: {
      title: "At-risk MRR by health band",
      body: "The Churn page splits your MRR across three health bands. High-risk customers are sorted by MRR with the largest first.",
    },
  };
}

export const INTELLIGENCE_PRICING = {
  price: "Free",
  priceLabel: INTELLIGENCE_FREE_SENTENCE,
  points: [
    `Nightly health scores for up to ${customerCap} customers per account`,
    "Four recommended actions",
    `Nightly plain-English assessment for the ${INTELLIGENCE_NARRATIVE_TOP_N} most at-risk customers`,
    // GRR is computed but drawn nowhere, so it is not ticked.
    "Daily MRR snapshots with NRR and movement waterfall",
    "Per-plan breakdown from Stripe subscription data",
    "Churn risk page with MRR by health band",
    // The customer page has no timeline (customer.tsx), so none is claimed.
    "Monthly narrative report on the dashboard",
    // Signals feeding Recovery timing and Disputes triage are left out: neither exists.
  ],
};

export const INTELLIGENCE_FAQS = [
  {
    question: "How is the health score calculated?",
    // Risk.ts's signals and baseline are the score; each factor that moved it is listed on the customer page with its points.
    answer: `${signalCount} signals move the score up or down from a baseline of ${HEALTH_SCORE_BASELINE}: ${signalsExplained}. The customer page shows each signal that moved the score and its points.`,
  },
  {
    question: "Does Intelligence affect my Recovery sequences?",
    // Foxhound has no deprioritize delay and computes no dispute triage: failed-payment RECOVERY_SCHEDULES are keyed on decline
    // category alone. It does keep the win-back gate (process.ts resolveWinbackStep1Offset), which delays win-back step 1 for
    // every customer not flagged winback_priority, so the answer says so (winback-copy.ts).
    answer: `Not for failed payments. Retries and recovery emails follow the decline category alone. Intelligence scores no dispute. One timing does change. ${INTELLIGENCE_WINBACK_SENTENCE}`,
  },
  {
    question: "What is the difference between Intelligence and the free Audit?",
    answer:
      "The Audit is a one-time snapshot of your Stripe account. Intelligence runs every night. It tracks customer health and MRR over time.",
  },
];

export const INTELLIGENCE_BOTTOM_CTA = {
  title: "Find at-risk customers before they cancel",
  sub: "Intelligence is free on every Foxhound account.",
};
