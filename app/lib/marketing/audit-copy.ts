import { formatDate } from "capsomer/behavior/time";
import { AUDIT_SUMMARY_STRUCTURE } from "~/lib/audit/summary";
import { ordinal } from "~/lib/billing/page";
import {
  AUDIT_LOOKBACK_DAYS,
  AUDIT_RECOVERY_ESTIMATE_PCT,
  CRON_SCHEDULE_MONTHLY_AUDIT,
} from "~/lib/constants";
import {
  AUDIT_ACCESS_ASK,
  AUDIT_ACCESS_PROMISE,
  AUDIT_GRANT_MINUTES,
  AUDIT_SCOPE_WORDS,
} from "~/lib/marketing/audit-access";
import { countWord } from "~/lib/marketing/decline-categories";
import { listText } from "capsomer/behavior/hooks";

// The /product/audit copy. Every product fact is read from Foxhound's engine, never typed: the lookback from
// AUDIT_LOOKBACK_DAYS, the scope and anonymous window from audit-access.ts, the auto-run day from CRON_SCHEDULE_MONTHLY_AUDIT,
// the summary's sentences from AUDIT_SUMMARY_STRUCTURE. Where a sentence would claim more than the audit does, the reason is
// beside the string. The recurring ones: the 30% recovery estimate is an assumption (AUDIT_RECOVERY_ESTIMATE_PCT) and no
// platform rate is shown; no dispute deadlines (narrowDispute keeps status, amount, currency, submissions); the expiring-card
// window is this month and next, expired included; no work on past failures (a sequence starts only from a later
// invoice.payment_failed); an anonymous run is not saved (a five-minute cookie, AUDIT_TOKEN_COOKIE, and the OAuth grant is
// revoked when it ends unless a Foxhound account holds that Stripe account); the scope is read_write because Stripe refuses
// read_only in production, so the copy says Stripe asks for read and write, Foxhound only reads and disconnects itself.

const AUDIT_AUTO_RUN_DAY = Number(CRON_SCHEDULE_MONTHLY_AUDIT.trim().split(/\s+/)[2]);
const autoRunDay = ordinal(AUDIT_AUTO_RUN_DAY);

const summarySentences = countWord(AUDIT_SUMMARY_STRUCTURE.length).toLowerCase();
const summaryPlan = listText(
  AUDIT_SUMMARY_STRUCTURE.map((s) => {
    const bare = s.replace(/\.$/, "");
    return bare.charAt(0).toLowerCase() + bare.slice(1);
  }),
);

/** A glyph, a title and one line per scope. */
export const AUDIT_SCOPES = [
  {
    icon: "↯",
    title: "Failed invoices",
    desc: "Unpaid invoices that failed, their total value, and the decline behind each",
  },
  {
    icon: "¤",
    title: "Failed one-time payments",
    desc: "Checkout and other one-time payments that failed and are still unpaid",
  },
  {
    icon: "⊘",
    title: "Expiring cards",
    desc: "Cards expired or expiring by the end of next month, and MRR at risk",
  },
  // The dispute read carries no deadline; it carries the amount.
  {
    icon: "⚖",
    title: "Open disputes",
    desc: "Active disputes, the amount at stake, and historical win rate",
  },
  { icon: "◎", title: "Business health", desc: "MRR, ARR, active subscriptions, and churn rate" },
];

/** How many scopes the audit reads, as a word ("Five"): counted from the cards above, never typed. */
export const AUDIT_SCOPE_COUNT_WORD = countWord(AUDIT_SCOPES.length);

export const AUDIT_META_DESCRIPTION =
  "Free Stripe diagnostic. See failed invoices, failed one-time payments, expiring cards, open disputes, and business health in 30 seconds. No account required.";

export const AUDIT_HERO = {
  headline: "Free audit of your Stripe account",
  sub: `The audit reads failed invoices, failed one-time payments, expiring cards, open disputes, and business health. An AI summary explains the result. It needs no signup and no credit card. Foxhound only reads and disconnects itself after ${AUDIT_GRANT_MINUTES} minutes.`,
  pricing: `Always free · No account required · Disconnects after ${AUDIT_GRANT_MINUTES} minutes`,
};

export const AUDIT_STEPS = [
  {
    title: "Authorize the audit",
    body: `Stripe asks for ${AUDIT_SCOPE_WORDS} access. Foxhound only reads during the audit. It disconnects itself after ${AUDIT_GRANT_MINUTES} minutes. The grant takes 30 seconds.`,
  },
  {
    title: "Foxhound runs the diagnostic",
    // Only the uncollectible-invoice and failed one-time payment reads are bounded by the lookback; open invoices, subscriptions and disputes are read whole
    // (app/lib/stripe/reads.ts), the dispute win rate is all time, expiring cards and business health are the account today.
    body: `Foxhound reads ${AUDIT_SCOPE_COUNT_WORD.toLowerCase()} scopes: failed invoices, failed one-time payments, expiring cards, open disputes, and business health. Failed invoices and failed one-time payments go back ${AUDIT_LOOKBACK_DAYS} days. AI writes a plain-English summary.`,
  },
  {
    title: "See your results",
    body: "Results show at once. Save them to a Foxhound account to keep a history and run the audit monthly.",
  },
];

export const AUDIT_BLOCKS = {
  scopes: {
    title: "What the audit reads",
    body: "Failed invoices show what is unrecovered. Failed one-time payments show the checkout and other payments that failed with no invoice behind them. Expiring cards show MRR at risk before the failure happens. Open disputes show the amount at stake and historical win rates. Business health shows MRR, ARR, active subscriptions, and churn rate.",
  },
  summary: {
    title: "AI summary",
    // The prompt asks for three sentences in a fixed plan and says nothing about a clean account; a static note stands in when
    // the model cannot answer (AUDIT_SUMMARY_FALLBACK).
    body: `Every audit result opens with an AI summary of ${summarySentences} sentences: ${summaryPlan}. A general note stands in if the summary cannot be written.`,
  },
  history: {
    title: "Audit history",
    // An anonymous run is not saved; a signed-in run is saved only when the audited Stripe account is connected to the account.
    body: `Results are not saved without an account. They show while the ${AUDIT_GRANT_MINUTES}-minute session lasts. A Foxhound account saves every audit of your connected Stripe account at /audit/dashboard. Turn on monthly auto-run and Foxhound runs the audit on the ${autoRunDay} of each month and emails you the results.`,
  },
};

export const AUDIT_PRICING = {
  price: "Free",
  priceLabel: "Always free",
  points: [
    "No account required",
    "Results are not saved without an account",
    `Reads only and disconnects after ${AUDIT_GRANT_MINUTES} minutes`,
    "Changes nothing in your Stripe account",
  ],
  included: [
    `${AUDIT_SCOPE_COUNT_WORD} diagnostic scopes: failed invoices, failed one-time payments, expiring cards, disputes, business health`,
    "AI-generated plain-English summary",
    "Persistent history with a Foxhound account",
    "Monthly auto-run with email delivery (toggle on in Settings)",
  ],
};

export const AUDIT_FAQS = [
  { question: "What does the AI summary say?", answer: AUDIT_BLOCKS.summary.body },
  {
    question: "Does the audit require a Foxhound account?",
    answer:
      "No. Connect your Stripe account at /audit and results appear at once. The audit asks for no email and no credit card. You can create a free account afterward to save results and run the audit monthly.",
  },
  {
    question: "What Stripe access does the audit request?",
    answer: `${AUDIT_ACCESS_ASK} The audit reads your invoices, payments, subscriptions, disputes, and customer data. It changes nothing in Stripe. ${AUDIT_ACCESS_PROMISE} You can also disconnect from your Stripe Dashboard at any time.`,
  },
  {
    question: "How accurate is the recovery estimate?",
    // The baseline is read from the constant the results page uses; there is no platform rate.
    answer: `It is an assumption. The estimate is ${AUDIT_RECOVERY_ESTIMATE_PCT}% of your unrecovered failed invoices and failed one-time payments. Foxhound has no measured recovery rate of its own yet. Your real result may be higher or lower. The other figures in the audit come straight from your account.`,
  },
];

export const AUDIT_BOTTOM_CTA = {
  title: "Run the audit on your Stripe account",
  sub: "It is free and takes 30 seconds.",
};

/** The Plain English preview: an example summary in the prompt's plan. Each figure is a separate part so it can be set in
 *  mono. The example's second sentence is what Foxhound fixes and its third the risk; the summary plan has no estimate. */
/** The sample account's figures: the summary states them and the picture sets them above it. */
export const AUDIT_SAMPLE_FIGURES = [
  { label: "Unrecovered", figure: "$4,820" },
  { label: "Failed invoices", figure: "6" },
  { label: "MRR at risk", figure: "$297/mo" },
];

export const AUDIT_SUMMARY_EXAMPLE: Array<string | { figure: string }> = [
  "Your account has ",
  { figure: AUDIT_SAMPLE_FIGURES[0]!.figure },
  " in unrecovered failed invoices across ",
  { figure: AUDIT_SAMPLE_FIGURES[1]!.figure },
  " invoices in the last ",
  { figure: String(AUDIT_LOOKBACK_DAYS) },
  " days. Foxhound recovers payments like these as they fail and bills only on what it recovers. Three cards expire by the end of next month. That puts ",
  { figure: AUDIT_SAMPLE_FIGURES[2]!.figure },
  " of MRR at risk.",
];

/** The Track over time preview: three example runs, dated on the day the monthly audit fires. */
export const AUDIT_HISTORY_EXAMPLE = [
  { month: 4, summary: "6 failed · 3 expiring · 0 disputes" },
  { month: 3, summary: "4 failed · 1 expiring · 1 dispute" },
  { month: 2, summary: "2 failed · 0 expiring · 0 disputes" },
].map((run) => ({
  date:
    formatDate(new Date(Date.UTC(2026, run.month, AUDIT_AUTO_RUN_DAY)), { style: "medium" }) ?? "",
  summary: run.summary,
}));
