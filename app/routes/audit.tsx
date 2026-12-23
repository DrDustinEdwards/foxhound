import { pageMeta } from "~/lib/seo/meta";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { ButtonLink } from "capsomer/react/link";
// Capsomer's tokens and the amber family (capbase layer), which the button, the link and the focus ring read. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

import { AUDIT_LOOKBACK_DAYS } from "~/lib/constants";
import { AUDIT_ACCESS_CHIP, AUDIT_GRANT_MINUTES } from "~/lib/marketing/audit-access";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";

import type { Route } from "./+types/audit";
import "~/audit-tool.css";

// The audit marketing page. No unsourced statistics: every figure on it is the audit's own.

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(loaderData, {
    title: "Free Stripe Revenue Leakage Audit",
    description:
      "See in 30 seconds what your Stripe account loses to failed payments, with no signup or credit card. Foxhound reads your real numbers.",
    path: "/audit",
  });
}

export const loader = siteUrlLoader;

// The covers list's five rows. The expiring-cards line includes already-expired cards, as the engine does. Past-due subscriptions and the Card Updater advisory render on the results page, not here.
const COVERS: ReadonlyArray<readonly [string, string]> = [
  [
    "Failed invoices",
    `Payments Stripe marked uncollectible in the last ${AUDIT_LOOKBACK_DAYS} days, the decline reason behind each one, and the estimated recoverable amount.`,
  ],
  [
    "Failed one-time payments",
    `Checkout and other one-time payments that failed in the last ${AUDIT_LOOKBACK_DAYS} days and are still unpaid, with the decline reason behind each one.`,
  ],
  [
    "Expiring cards",
    "Customers whose card has expired or expires by the end of next month, and the MRR at risk before those payments fail.",
  ],
  [
    "Open disputes",
    "Unmanaged chargebacks, your won and lost record, and revenue accepted without evidence submission.",
  ],
  ["Business health", "MRR, ARR, active subscriptions, voluntary versus involuntary churn rate."],
];

export default function AuditPage() {
  return (
    // Capsomer's amber family with Foxhound's own neutrals (.fh-cap, as /demos and /pricing).
    <div
      className="fh-audit-wrap fh-cap"
      data-cap-site="foxhound"
      data-family="amber"
      data-density="comfortable"
    >
      <div>
        <h1 className="fh-audit-title fh-semibold fh-text">
          See everything leaking from your Stripe account
        </h1>
        {/* The CTA is the audit, which needs no account; signup is what the results page offers afterwards. */}
        <p className="fh-mb-5-5 fh-copy fh-relaxed fh-soft">
          Authorize a short Stripe grant and Foxhound runs the full audit on the spot: what failed
          and why, what is expiring, where your disputes stand, and your recurring revenue. No
          account needed. Foxhound only reads, writes nothing back to Stripe, and disconnects itself
          after {AUDIT_GRANT_MINUTES} minutes.
        </p>
        <ButtonLink to="/audit/connect" className="fh-bold" variant="primary" size="lg">
          See my numbers
        </ButtonLink>
        <p className="fh-mt-3 fh-small fh-quiet">
          {AUDIT_ACCESS_CHIP}. 30 seconds. No account required.
        </p>
        <p className="fh-mt-2 fh-mono fh-tiny fh-quiet">
          The audit only reads &middot; Nothing is stored
        </p>
        {/* A 24px target for a link that stands alone. */}
        <a href="/demos/recovery" rel="nofollow" className="fh-audit-demo fh-copy fh-brand">
          View live demo &rarr;
        </a>
        <dl className="fh-audit-figures">
          <div>
            <dt className="fh-caption fh-quiet">of failed payments the audit reads</dt>
            <dd className="fh-mono fh-title fh-semibold fh-text">{AUDIT_LOOKBACK_DAYS} days</dd>
          </div>
          <div>
            <dt className="fh-caption fh-quiet">cost to run this audit today</dt>
            <dd className="fh-mono fh-title fh-semibold fh-text">$0</dd>
          </div>
        </dl>
      </div>

      <section className="fh-mk-ruled">
        <h2 className="fh-mb-5 fh-section fh-semibold fh-text">What the audit covers</h2>
        <dl className="fh-mk-rows">
          {COVERS.map(([title, desc]) => (
            <div key={title}>
              <dt className="fh-mb-1 fh-copy fh-medium fh-text">{title}</dt>
              <dd className="fh-small fh-relaxed fh-soft">{desc}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}

export const headers = () => publicPageHeaders();
