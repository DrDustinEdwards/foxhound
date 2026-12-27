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

// /product/intelligence copy. Facts are read from the engine, never typed, and no line may claim more than it does:
// four recommended actions from rules, none changing a sequence's timing; data is daily; no failed-payment retry,
// email or dispute triage is affected, though the first win-back email is delayed (winback-copy.ts); the narrative
// is a template with no model call, so no line says AI.

const customerCap = formatCount(INTELLIGENCE_MAX_CUSTOMERS_SCANNED);
const labels: string[] = Object.values(HEALTH_SIGNAL_LABELS);
const signalCount = countWord(labels.length);
const signalList = listText(labels);

/** Keyed by the engine's signals, so a new signal does not compile until its words are written. */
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
  headline: "Churn Risk Scores for Your Stripe Customers",
  sub: `Each customer gets a health score from 0 to 100. The score comes from ${signalList}. Foxhound recommends one of four actions. MRR, NRR, and churn rate update daily.`,
  pricing: "Free · No subscription · Account-wide",
};

export const INTELLIGENCE_STEPS = [
  {
    title: "Intelligence Scores Every Customer Nightly",
    // A sync reads up to the customer cap; the narrative assesses the top N most at risk.
    body: `${signalCount} signals combine into a health score from 0 to 100: ${signalList}. Every customer Foxhound reads from Stripe gets one, up to ${customerCap} per account. Each night Foxhound writes a plain-English assessment for the ${INTELLIGENCE_NARRATIVE_TOP_N} customers most at risk.`,
  },
  {
    // The two that ask for you are the Recommendations page's sections.
    title: "Foxhound Recommends One of Four Actions",
    body: "Personal outreach is recommended for a high-value customer showing risk. Other customers stay on the automated flow. High-value customers are flagged to watch closely.",
  },
  {
    title: "MRR Data Updates Daily",
    body: "Foxhound tracks new, expansion, reactivation, contraction, and churn MRR week by week. NRR and GRR come from your Stripe subscription data. You enter nothing by hand.",
  },
];

/** Takes the preview's active-customer figure. */
export function intelligenceBlocks(activeCustomers: string) {
  return {
    dashboard: {
      title: "MRR Trends and Plan Breakdown",
      // The narrative is on the dashboard, not the weekly digest; merchants' plan names are their own, so none is named.
      body: `MRR is tracked across ${activeCustomers} active customers and broken down by plan. A monthly narrative on the dashboard says what happened and what to watch. The change in MRR since yesterday shows on every load.`,
    },
    score: {
      title: "Customer Health Scores",
      body: `The health score comes from ${signalCount.toLowerCase()} signals: ${signalList}. Every signal that moved the score is shown with its points. Customers are sorted with the lowest score first.`,
    },
  };
}

export const INTELLIGENCE_PRICING = {
  price: "Free",
  priceLabel: INTELLIGENCE_FREE_SENTENCE,
  points: [`Nightly health scores for up to ${customerCap} customers per account`],
  included: [
    "Four recommended actions",
    `Nightly plain-English assessment for the ${INTELLIGENCE_NARRATIVE_TOP_N} most at-risk customers`,
    // GRR is computed but drawn nowhere, so it is not listed.
    "Daily MRR snapshots with NRR and movement waterfall",
    "Per-plan breakdown from Stripe subscription data",
    "Churn risk page with MRR by health band",
    // The customer page has no timeline, so none is claimed.
    "Monthly narrative report on the dashboard",
    // No signal feeds Recovery timing or Disputes triage, so neither is listed.
  ],
};

export const INTELLIGENCE_FAQS = [
  {
    question: "How Is At-Risk MRR Shown?",
    answer:
      "The Churn page splits your MRR across three health bands. High-risk customers are sorted by MRR with the largest first.",
  },
  {
    question: "How Is the Health Score Calculated?",
    answer: `${signalCount} signals move the score up or down from a baseline of ${HEALTH_SCORE_BASELINE}: ${signalsExplained}. The customer page shows each signal that moved the score and its points.`,
  },
  {
    question: "Does Intelligence Affect My Recovery Sequences?",
    // Win-back step 1 is delayed for customers not flagged winback_priority (resolveWinbackStep1Offset), so say so.
    answer: `Not for failed payments. Retries and recovery emails follow the decline category alone. Intelligence scores no dispute. One timing does change. ${INTELLIGENCE_WINBACK_SENTENCE}`,
  },
  {
    question: "What Is the Difference Between Intelligence and the Free Audit?",
    answer:
      "The Audit is a one-time snapshot of your Stripe account. Intelligence runs every night. It tracks customer health and MRR over time.",
  },
];

export const INTELLIGENCE_BOTTOM_CTA = {
  title: "Find At-Risk Customers Before They Cancel",
  sub: "Intelligence is free on every Foxhound account.",
};
