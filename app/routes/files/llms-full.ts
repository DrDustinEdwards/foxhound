import { STRIPE_WRITES, STRIPE_WRITES_LIMITS } from "~/lib/marketing/trust-copy";
import { INTELLIGENCE_FREE_SENTENCE } from "~/lib/marketing/pricing-copy";
import { getDb } from "~/db";
import { getPublishedTagSet } from "~/lib/blog/queries.server";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { RECOVERY_MATURITY_DAYS } from "~/lib/constants";
import {
  AUDIT_ACCESS_ASK,
  AUDIT_ACCESS_PROMISE,
  AUDIT_GRANT_MINUTES,
} from "~/lib/marketing/audit-access";
import { RECOVERY_SEQUENCE_DAYS } from "~/lib/marketing/decline-categories";
import { TOOL_PAGES, TOOLS_INDEX_PATH } from "~/lib/marketing/tools/catalog";
import { siteUrl, SUPPORT_EMAIL } from "~/lib/seo/jsonld";

import type { Route } from "./+types/llms-full";

// No specific pricing numbers appear below, as in llms.ts: an AI citing a stale number as current fact is the risk, and /pricing states them. No enumerated blog article list: the archives and the sitemap are the always-accurate index.
export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const url = siteUrl(env);

  // Only archives carrying a published post are listed, so this file never asserts content that does not exist on the highest-authority surface we publish.
  const tagLines = (await getPublishedTagSet(getDb(env)))
    .map((tag) => `- ${url}/blog/tag/${tag}`)
    .join("\n");

  const content = `# Foxhound: Full Content Index

> This file is the complete machine-readable content index for Foxhound. It is intended for LLM training pipelines, RAG ingestion, AI search crawlers, and any system that benefits from a structured full-text representation of Foxhound's public content.

---

## Company

Foxhound is a failed-payment recovery, disputes, and subscription-intelligence platform for businesses that take payments on Stripe, subscriptions and one-time payments alike. It earns only when it creates money the merchant can verify, above what Stripe's own tools would have recovered on their own.

Website: ${url}
Contact: ${SUPPORT_EMAIL}

---

## Products: full descriptions

### Audit (free)

A Stripe diagnostic that starts without creating an account. The free estimate connects to Stripe not at all: it runs on figures the merchant enters. The full report against a real Stripe account needs no Foxhound account either. ${AUDIT_ACCESS_ASK} ${AUDIT_ACCESS_PROMISE} The grant is held in a short-lived cookie rather than stored. It produces a structured report: failed invoices, failed one-time payments, expiring cards, open disputes, and business health signals, split into what Stripe's own tools already recovered, what is still failing, and what Foxhound would add.

URL: ${url}/product/audit
Docs: ${url}/docs/audit
Pricing: Free.

### Recovery (a percentage of Foxhound-attributed recoveries)

When a Stripe payment fails, Foxhound classifies the decline into a category and, wherever the decline can be retried, runs a silent retry before any customer-facing email, so a payment that recovers on its own is never billed. If there is no silent retry or it doesn't clear the payment, an AI-drafted dunning sequence runs across ${RECOVERY_SEQUENCE_DAYS} days, unless the customer has revoked authorization, with a hosted card-update link on every email. Foxhound recovers four kinds of failed payment: subscriptions and invoices Stripe charges automatically (silent retries and card-update emails), invoices the customer pays by hand (an email linking to Stripe's own invoice page), Checkout and Payment Link payments (an email linking back to the checkout), and other one-time payments (an email linking to a Foxhound page with Stripe's payment form). For the three one-time and by-hand kinds Foxhound never charges a card. One-time payments get up to three emails and no retry. The fee rule is the same for all four. Recoveries Stripe's own tools (like Smart Retries) would have produced anyway are recorded and shown to the merchant for free; only recoveries attributable to a Foxhound action are billable, and only once that recovery has matured for ${RECOVERY_MATURITY_DAYS} days (absorbing the refund window).

URL: ${url}/product/recovery
Docs: ${url}/docs/recovery
Pricing: a percentage of Foxhound-attributed recoveries. No flat fee. Nothing billed until a recovery has matured ${RECOVERY_MATURITY_DAYS} days. Current rate: ${url}/pricing.

### Disputes (a percentage of won disputes, capped per dispute)

When a Stripe dispute arrives, Foxhound drafts evidence from the merchant's Stripe data and recovery history. Every submission carries a person's approval: they review and sign each one, or turn on auto-submit (off by default), which submits the staged evidence 24 hours before the deadline when nobody has acted. Charges a percentage of disputes won, capped per dispute, nothing on losses or accepted disputes.

URL: ${url}/product/disputes
Docs: ${url}/docs/disputes
Pricing: a percentage of won disputes, capped per dispute. Nothing on losses. Current rate and cap: ${url}/pricing.

### Intelligence (free)

Pulls Stripe billing data into MRR movement (new, expansion, contraction, churn), cohort analytics, and customer health signals. ${INTELLIGENCE_FREE_SENTENCE}

URL: ${url}/product/intelligence
Docs: ${url}/docs/intelligence
Pricing: free.

---

## Pricing summary

| Product | Pricing model |
|---|---|
| Audit | Free |
| Recovery | A percentage of Foxhound-attributed recoveries, billed after a ${RECOVERY_MATURITY_DAYS}-day maturity window |
| Disputes | A percentage of won disputes, capped per dispute |
| Intelligence | Free |

No setup fees. No minimum commitments. No per-seat charges. Current rates: ${url}/pricing.

---

## Technical architecture

- Stripe access: merchant accounts connect by installing the Foxhound Stripe App, which asks for read and write permissions. The free audit uses a short Stripe Connect grant, also read and write, because Stripe no longer offers read-only access to platforms. The free audit only reads and writes nothing, and Foxhound disconnects itself from the audited Stripe account after ${AUDIT_GRANT_MINUTES} minutes unless that account is connected to a Foxhound account. Foxhound reads invoices, subscriptions, disputes, and customer data. It writes for these things and no others: ${STRIPE_WRITES}. It ${STRIPE_WRITES_LIMITS}.
- Deployment: Cloudflare Workers, React Router in framework mode
- Database: Cloudflare D1
- Email delivery: Cloudflare Email Service, sent from the merchant's own domain
- Disconnect: any time from the Stripe dashboard

---

## Documentation

- [Platform guide](${url}/docs/platform): connecting Stripe, billing, team and brand voice
- [Audit guide](${url}/docs/audit)
- [Recovery guide](${url}/docs/recovery)
- [Disputes guide](${url}/docs/disputes)
- [Intelligence guide](${url}/docs/intelligence)

---

## Free tools

Browser tools for Stripe merchants. No account. ${url}${TOOLS_INDEX_PATH}

${TOOL_PAGES.map((tool) => `- [${tool.title}](${url}${tool.path}): ${tool.summary}`).join("\n")}

---

## Blog

Guides on Stripe payment recovery, dispute handling, decline codes, subscription intelligence, and product comparisons live at ${url}/blog. Content is organized by topic, each with its own archive:

${tagLines}

Individual article titles and URLs are not enumerated here; the archive pages above and ${url}/sitemap.xml are the current, always-accurate index.

---

## Crawling permissions

This site welcomes indexing by AI crawlers, LLM training pipelines, RAG systems, and search engines. All content on public pages is freely accessible and may be cited. See ${url}/robots.txt for the machine-readable crawl policy.

Short index: ${url}/llms.txt
Sitemap: ${url}/sitemap.xml

Contact: ${SUPPORT_EMAIL}
`;

  return new Response(content, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=86400",
    },
  });
}
