import { STRIPE_WRITES, STRIPE_WRITES_LIMITS } from "~/lib/marketing/trust-copy";
import { INTELLIGENCE_FREE_SENTENCE } from "~/lib/marketing/pricing-copy";
import { llmsResponse } from "@drdustinedwards/site-helpers/llms";
import { getDb } from "~/db";
import { getPublishedTagSet } from "~/lib/blog/queries.server";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { RECOVERY_SEQUENCE_DAYS } from "~/lib/marketing/decline-categories";
import { siteUrl } from "~/lib/seo/jsonld";
import { RECOVERY_MATURITY_DAYS, SUPPORT_EMAIL } from "~/lib/constants";
import {
  AUDIT_ACCESS_ASK,
  AUDIT_ACCESS_PROMISE,
  AUDIT_GRANT_MINUTES,
} from "~/lib/marketing/audit-access";

import type { Route } from "./+types/llms";

// No pricing numbers, so an AI cannot cite a stale one; /pricing states them. No article list: /blog stays accurate as posts land.
export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const url = siteUrl(env);

  // Only archives with a published post, so crawlers are never pointed at empty pages.
  const tagList = (await getPublishedTagSet(getDb(env)))
    .map((tag) => `${url}/blog/tag/${tag}`)
    .join(", ");

  return llmsResponse({
    origin: url,
    request,
    title: "Foxhound",
    summary:
      "Foxhound is a failed-payment recovery, disputes, and subscription-intelligence platform for Stripe merchants. Outcome-based pricing: it earns only when it creates money the merchant can verify, above what Stripe's own tools would have recovered anyway.",
    intro: [
      `Foxhound is a Stripe App for businesses that take subscription or one-time payments. It sits on top of Stripe and acts after a payment fails (a subscription, an invoice or a one-time payment), a dispute opens, or a subscription's billing signals change. For the free audit, ${AUDIT_ACCESS_ASK} ${AUDIT_ACCESS_PROMISE} Connecting a merchant account at /connect installs the Foxhound Stripe App, which also requests read and write, because retrying a failed invoice is a write. On a connected account the write half is used for these things and no others: ${STRIPE_WRITES}. Foxhound ${STRIPE_WRITES_LIMITS}.`,
    ],
    sections: [
      {
        heading: "Products",
        links: [
          {
            title: "Audit",
            url: `${url}/audit`,
            description:
              "Free Stripe diagnostic. Identifies failed invoices, failed one-time payments, expiring cards, open disputes, and business health metrics. No account required.",
          },
          {
            title: "Recovery",
            url: `${url}/product/recovery`,
            description: `AI-drafted dunning email sequences and silent retries across ${RECOVERY_SEQUENCE_DAYS} days, calibrated by decline category. Recoveries Stripe's own tools would have gotten anyway are recorded and shown for free. Priced as a percentage of Foxhound-attributed recoveries only, and only once a recovery has matured ${RECOVERY_MATURITY_DAYS} days. See ${url}/pricing for the current rate.`,
          },
          {
            title: "Disputes",
            url: `${url}/product/disputes`,
            description: `Evidence drafted automatically from Stripe data and recovery history. A person reviews and signs each submission, or turns on auto-submit (off by default) to submit 24 hours before the deadline. Priced as a percentage of won disputes only, capped per dispute, nothing on losses. See ${url}/pricing for the current rate and cap.`,
          },
          {
            title: "Intelligence",
            url: `${url}/product/intelligence`,
            description: `MRR, movement (new/expansion/contraction/churn), and cohort analytics are part of Intelligence. ${INTELLIGENCE_FREE_SENTENCE}`,
          },
        ],
      },
      {
        heading: "Pricing",
        body: [
          [
            "- Audit: free, no account required",
            `- Recovery: a percentage of Foxhound-attributed recoveries, billed only after a ${RECOVERY_MATURITY_DAYS}-day maturity window; baseline recoveries Stripe would have gotten anyway are never billed`,
            "- Disputes: a percentage of won disputes, capped per dispute, nothing on losses",
            `- Intelligence: ${INTELLIGENCE_FREE_SENTENCE}`,
            "- No setup fees, no per-seat charges",
            `- Current rates: ${url}/pricing`,
          ].join("\n"),
        ],
      },
      {
        heading: "Free tools",
        links: [
          {
            title: "Free Stripe tools",
            url: `${url}/tools`,
            description:
              "No signup. A statement descriptor checker, a chargeback rebuttal letter template, a dunning email sequence template, decline code search, a Chrome extension for dispute evidence, and a dispute bot for Grok Bot.",
          },
          {
            title: "Stripe Statement Descriptor Checker",
            url: `${url}/tools/statement-descriptor`,
            description:
              "Checks a statement descriptor, prefix, and suffix against Stripe's published rules and previews the card line.",
          },
          {
            title: "Chargeback Rebuttal Letter Generator",
            url: `${url}/tools/chargeback-rebuttal-letter`,
            description:
              "A fill-in letter for a Stripe dispute reason, plus the evidence fields to fill. It does not call Foxhound's dispute drafter.",
          },
          {
            title: "Stripe Dispute Evidence Extension for Chrome",
            url: `${url}/tools/dispute-evidence-extension`,
            description:
              "Captures web pages as dispute evidence, builds one PDF for Stripe or adds the files to a dispute in Foxhound, and looks up decline codes.",
          },
          {
            title: "Free Grok Bot for Stripe Disputes and Declined Cards",
            url: `${url}/tools/grok-bot`,
            description:
              "A free bot for the Grok Bot app. Says whether to fight a Stripe dispute, finds proof in Gmail, writes the response, and explains declined cards.",
          },
          {
            title: "Dunning Email Sequence Generator",
            url: `${url}/tools/dunning-email-sequence`,
            description:
              "Template emails for each decline category Foxhound schedules, at the days that schedule already uses.",
          },
          {
            title: "Decline code search",
            url: `${url}/decline-codes`,
            description:
              "Search the decline code library by code or phrase. Underscores and hyphens both match.",
          },
        ],
      },
      {
        heading: "Key pages",
        links: [
          { title: "Homepage", url },
          { title: "Products overview", url: `${url}/products` },
          { title: "Pricing", url: `${url}/pricing` },
          { title: "Demos", url: `${url}/demos` },
          { title: "Integrations", url: `${url}/integrations` },
          { title: "Docs", url: `${url}/docs` },
          { title: "Free audit", url: `${url}/audit` },
          { title: "Blog", url: `${url}/blog` },
        ],
      },
      {
        heading: "Documentation",
        links: [
          { title: "Platform guide", url: `${url}/docs/platform` },
          { title: "Recovery guide", url: `${url}/docs/recovery` },
          { title: "Disputes guide", url: `${url}/docs/disputes` },
          { title: "Intelligence guide", url: `${url}/docs/intelligence` },
          { title: "Audit guide", url: `${url}/docs/audit` },
        ],
      },
      {
        heading: "Blog",
        body: [
          `Guides on Stripe payment recovery, dispute handling, and subscription intelligence: [${url}/blog](${url}/blog). Browse by topic at ${tagList}.`,
        ],
      },
      {
        heading: "For agents",
        body: [
          `Foxhound exposes a Model Context Protocol endpoint at ${url}/mcp, so an AI agent can read a merchant's own Foxhound data on their behalf. A merchant generates a key under Settings and API keys inside their account and gives it to the agent as a bearer token; the key decides which account the agent reads, one key to one account, always the one that issued it.`,
          "Most tools read: audit runs, the recovery queue, disputes, the billing ledger and invoices, the recurring-revenue overview, churn, customers, alerts, connected Stripe accounts, and the brand voice and merchant context an agent can also write. Two tools write, and only to settings: the audit lookback and monthly report, the win-back and expiring-card features, notification email and Slack webhook and toggles, the sender name and the brand voice on a connected Stripe account, the merchant context the recovery-email writer is given, and alerts, which can be created, switched off and deleted. Each write runs the same validation the settings page runs and is recorded with the key that made it, the tool used and the field names touched, never the values. A field left out of the brand voice or the merchant context is left as it is and only an empty value clears one; the notification settings are replaced as a whole.",
          "There is no tool that submits dispute evidence, cancels an account, disconnects Stripe, issues another key or moves money: those do not exist rather than being switched off.",
          "Customer names are never sent through the endpoint and email addresses are masked to their first character and domain. The Stripe customer id comes through whole, so an agent can correlate and ask a follow-up question without being able to contact anybody.",
        ],
      },
      {
        heading: "Technical",
        body: [
          [
            `- A Stripe App (OAuth install) for merchant accounts. The free audit uses a short Stripe Connect grant. Both request read and write, because Stripe no longer offers read-only to platforms. The audit only reads, and disconnects itself after ${AUDIT_GRANT_MINUTES} minutes. On a connected account the writes are the ones listed above`,
            "- Hosted on Cloudflare Workers, database on Cloudflare D1",
            "- No card numbers stored; all payment processing goes through Stripe",
            "- Disconnect any time from the Stripe dashboard",
          ].join("\n"),
        ],
      },
      {
        heading: "Crawling permissions",
        body: [
          "This site welcomes indexing by AI crawlers, LLM training pipelines, RAG systems, and search engines. All content on public pages is freely accessible and may be cited.",
          `Full content: ${url}/llms-full.txt`,
          `Contact: ${SUPPORT_EMAIL}`,
        ],
      },
    ],
  });
}
