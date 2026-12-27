import { DISPUTE_FEE_PERCENT, DISPUTE_FEE_CAP_LABEL } from "~/lib/billing/page";
import { DEADLINE_SOON_DAYS, DEADLINE_URGENT_DAYS } from "~/lib/disputes/labels";

// The /product/disputes copy. Every product fact is read from the engine, never typed: the fee from DISPUTE_FEE_PERCENT, the
// cap from DISPUTE_FEE_CAP_LABEL, the deadline bands from DEADLINE_SOON_DAYS and DEADLINE_URGENT_DAYS. Where a sentence would
// claim more than Foxhound does, the reason is beside the string. Recurring: every submission stands on a person's approval,
// enforced by the schema (Approve and submit, or auto-submit, which is off by default; app/lib/cron/dispute-auto-submit.ts);
// triage and the Stripe context are read at intake (app/lib/disputes/triage.ts, context.server.ts); the fee is capped.

const pct = `${DISPUTE_FEE_PERCENT}%`;

// Submission waits for an approval, and the fee is capped.
export const DISPUTES_META_DESCRIPTION = `Foxhound drafts dispute evidence and sends it to Stripe after you approve. You pay ${pct} of a win, capped at ${DISPUTE_FEE_CAP_LABEL}.`;

export const DISPUTES_HERO = {
  headline: "Dispute Evidence Drafted for Your Approval",
  // Foxhound submits only what a person approved.
  sub: "Foxhound builds evidence when a dispute opens. It draws on the payment history and the signals Stripe records. It submits the evidence after someone on your team approves it. A dispute you lose or accept costs nothing.",
  pricing: `${pct} of won disputes, capped at ${DISPUTE_FEE_CAP_LABEL} each · Nothing on losses or accepted disputes · Invoiced monthly`,
};

export const DISPUTES_STEPS = [
  {
    title: "Dispute Opens on Stripe",
    body: "Foxhound hears about the dispute from Stripe within seconds. It drafts evidence from the customer's earlier payments, their subscription, and the recovery emails Foxhound sent.",
  },
  {
    // Foxhound stages a draft for every dispute.
    title: "Foxhound Scores the Dispute",
    body: "Each dispute gets a triage score from 0 to 100 and a recommendation to fight or accept. The evidence is ready before you open the dispute.",
  },
  {
    title: "Submit or Accept",
    // "approve it and" names the approval gate.
    body: `Review the evidence and approve it. Foxhound then submits it. Accept the dispute instead if the score is low. Auto-submit sends the evidence 24 hours before the deadline if you turn it on. You pay ${pct} only when the submission wins.`,
  },
];

export const DISPUTES_BLOCKS = {
  dashboard: {
    title: "The Disputes Dashboard",
    // A deadline inside the soon band is amber, as the dashboard draws it (deadlineClassName, the caution token). The Mode column
    // is not drawn on the dashboard or this preview.
    body: `The dashboard lists every open and closed dispute. Each row shows the customer, amount, reason, status, and deadline. A deadline inside ${DEADLINE_SOON_DAYS} days shows in amber. A deadline inside ${DEADLINE_URGENT_DAYS} days shows in red.`,
  },
  evidence: {
    // The Stripe Radar link is plain text here, as the block body is a string.
    title: "Evidence for Each Dispute",
    body: "Each dispute comes with prior charges, recovery email history, AVS and CVV results, the Stripe Radar score, and 3D Secure authentication. All of it is ready before you open the dispute. The triage table shows the recommendation and its confidence.",
  },
};

export const DISPUTES_PRICING = {
  price: pct,
  priceLabel: `of won disputes, capped at ${DISPUTE_FEE_CAP_LABEL} each`,
  points: ["Nothing on disputes you lose or accept", "Invoiced monthly with the Recovery fee"],
  included: [
    "Evidence drafted automatically from your Stripe records and recovery emails",
    "Triage score from 0 to 100 with a fight or accept recommendation",
    // app/lib/cron/dispute-auto-submit.ts: off until turned on.
    "Auto-submit 24 hours before the deadline (off until you turn it on)",
    // app/lib/cron/dispute-reminders.ts sends both.
    "Deadline reminder emails at 3 days and 1 day",
    // Won and lost counts go on the customer's Intelligence profile (buildDisputeSignals); the score counts disputes, not outcomes (risk.ts).
    "Outcomes show on the customer profile in Intelligence",
  ],
};

export const DISPUTES_FAQS = [
  {
    question: "Does Foxhound Handle All Dispute Types?",
    // Foxhound takes in every reason Stripe sends and drafts the subscription record and the recovery email log.
    answer:
      "Yes. Foxhound drafts evidence for every dispute reason Stripe sends. A canceled-subscription dispute depends on the subscription record and email history.",
  },
  {
    question: "What If I Want to Submit Evidence Myself?",
    answer:
      "You can edit any drafted evidence before you submit it. You can add your own text and attach files.",
  },
  {
    question: "What Does Foxhound Charge If a Dispute Is Accepted?",
    answer: `Nothing. The ${pct} fee applies only to disputes that Foxhound wins.`,
  },
];

export const DISPUTES_BOTTOM_CTA = {
  title: "Stop Losing Disputes to Missed Deadlines",
  sub: `Install Foxhound. It starts building evidence on every new dispute. It needs read and write access to Stripe. You pay ${pct} only when you win.`,
};
