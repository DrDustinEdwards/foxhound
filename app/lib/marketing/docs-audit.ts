import { RECOVERY_FEE_PERCENT } from "~/lib/billing/page";
import {
  AUDIT_LOOKBACK_DAYS,
  AUDIT_RECOVERY_ESTIMATE_PCT,
  CAU_EVENT_RETENTION_DAYS,
  MIN_EXPIRED_DECLINES_FOR_CAU_ADVISORY,
} from "~/lib/constants";
import {
  AUDIT_ACCESS_ASK,
  AUDIT_ACCESS_PROMISE,
  AUDIT_GRANT_MINUTES,
} from "~/lib/marketing/audit-access";
import { AUDIT_SCOPE_COUNT_WORD } from "~/lib/marketing/audit-copy";
import { DECLINE_CATEGORY_COUNT_WORD_LOWER } from "~/lib/marketing/decline-categories";
import type { DocGuide } from "~/lib/marketing/docs-content";

const scopeCount = AUDIT_SCOPE_COUNT_WORD.toLowerCase();

export const AUDIT_GUIDE: Omit<DocGuide, "datePublished"> = {
  slug: "audit",
  title: "Audit",
  description: "The free audit shows what failed in your Stripe account and what is still unpaid.",
  heading: "Audit",
  sections: [
    {
      heading: "How the Audit Works",
      body: [
        {
          kind: "p",
          body: [
            "The audit at ",
            { link: "/audit", to: "/audit" },
            ` connects to your Stripe account with OAuth. It reads the last ${AUDIT_LOOKBACK_DAYS} days. When you are signed in it reads the lookback you set under Settings and Audit. It reads ${scopeCount} scopes and puts a short written summary at the top.`,
          ],
        },
        "Connect Stripe from the audit page. The audit runs while you wait. The audit only reads. It writes nothing back to Stripe.",
        "No Foxhound account is required. You can share the audit link with colleagues. They can run it on their own Stripe account without signing up.",
        {
          kind: "note",
          body: `The audit uses its own connection. A Foxhound account uses a separate one. ${AUDIT_ACCESS_ASK} ${AUDIT_ACCESS_PROMISE} The audit never touches your billing configuration, your subscriptions, or your payment methods.`,
        },
      ],
    },
    {
      heading: `The ${AUDIT_SCOPE_COUNT_WORD} Scopes`,
      body: [
        { kind: "widget", name: "audit-scopes" },
        { kind: "h3", text: "Failed Invoices" },
        `This scope covers invoices that Stripe marked uncollectible in the lookback window, and open invoices past their due date. A subscription payment that Stripe is still collecting is under past-due subscriptions. It shows how many there are and their total value. It splits the total across the ${DECLINE_CATEGORY_COUNT_WORD_LOWER} Foxhound decline categories.`,
        `The audit does not project a recovery rate from platform-wide statistics. Its recoverable estimate is a flat assumption of ${AUDIT_RECOVERY_ESTIMATE_PCT}%. There is no Foxhound history yet to measure a rate from.`,
        { kind: "h3", text: "Failed One-Time Payments" },
        "This scope covers every one-time payment created in the lookback window that failed and is still unpaid. That means a Stripe Checkout, a Payment Link, or another payment with no invoice behind it. The audit shows how many there are and their total value. It splits the total across the same decline categories. A payment that belongs to an invoice is counted once, with the failed invoices.",
        "An account can have more payments than one audit checks. The results then say the figure is a lower bound and not a complete count.",
        { kind: "h3", text: "Expiring Cards" },
        "This scope covers active subscriptions whose card has expired or expires this month or next. Each customer is counted once. The audit shows the MRR at risk if those payments fail.",
        {
          kind: "p",
          body: [
            { strong: "Card Account Updater signal." },
            ` The Stripe card updater prevents many expired-card failures before they happen. The audit checks the last ${CAU_EVENT_RETENTION_DAYS} days. It shows an advisory when Stripe updated none of your cards and ${MIN_EXPIRED_DECLINES_FOR_CAU_ADVISORY} or more expired-card declines hit your account in that window. The advisory lists the common causes.`,
          ],
        },
        { kind: "h3", text: "Open Disputes" },
        "This scope covers every open dispute. It shows how many there are and the amount at stake. It also shows the disputes you lost without submitting any evidence. Your won and lost record sits beside them.",
        { kind: "h3", text: "Business Health" },
        "This scope shows your MRR, ARR, active subscription count, and churn rate. Churn is split in two. Voluntary churn means the customer canceled. Involuntary churn means a payment failed. Foxhound works on the involuntary rate.",
      ],
    },
    {
      heading: "Reading Your Results",
      body: [
        "The summary at the top is a few plain sentences on what stands out. A fixed sentence takes its place when the AI model is not available.",
        `The results below it come in three sections. Revenue Leaking Now shows failed invoices by category, the Card Updater line, failed one-time payments by category, expiring cards, and past-due subscriptions. It also shows a recoverable estimate that assumes ${AUDIT_RECOVERY_ESTIMATE_PCT}% of the failed invoices and failed one-time payments come back. Disputes and Business Snapshot follow. A scope that could not be read says so. It does not show a zero that would mean unknown. A run saved before the audit read one-time payments says they were not measured on that run.`,
      ],
    },
    {
      heading: "Saving Results",
      body: [
        {
          kind: "p",
          body: [
            "Sign in to Foxhound before you run the audit. The run is then saved to ",
            { link: "Audit history", to: "/audit/dashboard" },
            ". Each run has its own page. You can follow your numbers over time. A run is saved only when the Stripe account you audited is the one connected to your Foxhound account. An audit of another Stripe account still shows you the results. It is not saved to your history.",
          ],
        },
        `Nothing is stored without an account. The results page reads your Stripe account while the ${AUDIT_GRANT_MINUTES}-minute audit session lasts. Foxhound then disconnects itself unless you have connected a Foxhound account. Run the audit again to see new numbers.`,
      ],
    },
    {
      heading: "Auto-Run",
      body: [
        "Auto-run needs a Foxhound account. Turn on the monthly audit digest under Settings and Audit. Foxhound then runs the whole audit on the 1st of each month. It emails the result to your notification address. The email links to that run and says what Foxhound recovered for you. It is one email. It uses the lookback you set on the same page. Nothing is billed for it.",
        {
          kind: "note",
          body: "The report reads your Stripe account fresh. It needs a live Stripe connection for that. The records Foxhound keeps are not enough. A scope that Stripe would not answer for says so in the email and on the page. Nothing is sent when auto-run is off.",
        },
      ],
    },
    {
      heading: "Using the Audit to Evaluate Foxhound",
      body: [
        `The failed invoices scope and the failed one-time payments scope show what Foxhound would work on. They are the money that failed and is still unpaid. The Foxhound fee is ${RECOVERY_FEE_PERCENT}% of a recovery it can show it caused. Foxhound charges nothing on what Stripe recovers by itself. No recovery means no cost.`,
        "Both scopes can read zero. Foxhound Recovery then has nothing to add right now. The audit will not tell you otherwise.",
      ],
    },
  ],
};
