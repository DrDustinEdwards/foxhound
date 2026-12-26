import { pageMeta } from "~/lib/seo/meta";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { ButtonLink } from "capsomer/react/link";
import { AuditSamplePicture } from "~/components/audit-previews";
import { AUDIT_BOTTOM_CTA } from "~/lib/marketing/audit-copy";
import { Closing } from "~/components/home-parts";
import { ProductHero, SectionHeading } from "~/components/product-sections-cap";
import "capsomer/panel.css";
import "capsomer/button.css";
// Capsomer's tokens and the amber family (capbase layer), which the panel, the badge, the field, the select, the alert, the button and the focus ring read. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

import { AUDIT_LOOKBACK_DAYS } from "~/lib/constants";
import { AUDIT_ACCESS_CHIP } from "~/lib/marketing/audit-access";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";

import type { Route } from "./+types/audit";
import "~/audit-tool.css";
import "~/products.css";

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

// What the audit reads, five entries. The expiring-cards entry includes already-expired cards, as the engine does. Past-due subscriptions and the Card Updater advisory render on the results page, not here.
const COVERS: ReadonlyArray<readonly [string, string]> = [
  [
    "Failed Invoices",
    `Payments that Stripe marked uncollectible in the last ${AUDIT_LOOKBACK_DAYS} days. Each shows its decline reason and an estimate of what is recoverable.`,
  ],
  [
    "Failed One-Time Payments",
    `Checkout and other one-time payments that failed in the last ${AUDIT_LOOKBACK_DAYS} days and are still unpaid. Each shows its decline reason.`,
  ],
  [
    "Expiring Cards",
    "Customers whose card has expired or expires by the end of next month. The audit shows the MRR at risk.",
  ],
  [
    "Open Disputes",
    "Open chargebacks, your won and lost record, and the revenue from disputes accepted without evidence.",
  ],
  ["Business Health", "MRR, ARR, active subscriptions, and voluntary versus involuntary churn."],
];

const RUN = { href: "/audit/connect", label: "Run your free audit" };

export default function AuditPage() {
  return (
    // Capsomer's amber family with Foxhound's own neutrals (.fh-cap, as /demos and /pricing).
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber" data-density="comfortable">
      <ProductHero
        headline="See What Failed in Your Stripe Account"
        sub={`The free audit reads your last ${AUDIT_LOOKBACK_DAYS} days in Stripe. It takes 30 seconds and needs no Foxhound account.`}
        pricing={`Free · ${AUDIT_ACCESS_CHIP}`}
        picture={<AuditSamplePicture />}
        primaryCTA={RUN}
        secondaryCTA={{ href: "/docs/audit", label: "Read the guide" }}
      />
      <section className="fh-product-band-2">
        <div className="fh-mk-wrap">
          <SectionHeading>What the Audit Covers</SectionHeading>
          <ul role="list" className="fh-name-rows">
            {COVERS.map(([title, desc]) => (
              <li key={title}>
                <div className="fh-mb-2 fh-body fh-medium fh-text">{title}</div>
                <p className="fh-copy fh-soft">{desc}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>
      <Closing
        title={AUDIT_BOTTOM_CTA.title}
        text={AUDIT_BOTTOM_CTA.sub}
        actions={
          <>
            <ButtonLink to={RUN.href} variant="primary" size="lg">
              {RUN.label}
            </ButtonLink>
            <ButtonLink to="/demos/recovery" rel="nofollow" variant="secondary" size="lg">
              Open the demo
            </ButtonLink>
          </>
        }
      />
    </div>
  );
}

export const headers = () => publicPageHeaders();
