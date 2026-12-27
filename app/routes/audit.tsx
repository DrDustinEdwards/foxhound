import { pageMeta } from "~/lib/seo/meta";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { ButtonLink } from "capsomer/react/link";
import { AuditHistoryPreview, AuditSamplePicture } from "~/components/audit-previews";
import {
  AUDIT_BLOCKS,
  AUDIT_BOTTOM_CTA,
  AUDIT_FAQS,
  AUDIT_HERO,
  AUDIT_SCOPES,
  AUDIT_STEPS,
} from "~/lib/marketing/audit-copy";
import { Closing } from "~/components/home-parts";
import {
  FeatureBlocks,
  HowItWorks,
  ProductFAQ,
  ProductHero,
  SectionHeading,
} from "~/components/product-sections-cap";
import "capsomer/panel.css";
import "capsomer/button.css";
// Capsomer's tokens and the amber family (capbase layer), which the panel, the badge, the field, the select, the alert, the button and the focus ring read. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

import { siteUrlLoader } from "~/lib/seo/site-url-loader";

import type { Route } from "./+types/audit";
import "~/audit-tool.css";
import "~/products.css";

// The audit, both a product page and where it starts. It is free, so it has no Pricing section. No unsourced statistics: every figure on it is the audit's own.

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(loaderData, {
    title: "Free Stripe Revenue Leakage Audit",
    description:
      "See in 30 seconds what your Stripe account loses to failed payments, with no signup or credit card. Foxhound reads your real numbers.",
    path: "/audit",
  });
}

export const loader = siteUrlLoader;

const RUN = { href: "/audit/connect", label: "Run your free audit" };

export default function AuditPage() {
  return (
    // Capsomer's amber family with Foxhound's own neutrals (.fh-cap, as /demos and /pricing).
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber" data-density="comfortable">
      <ProductHero
        {...AUDIT_HERO}
        picture={<AuditSamplePicture />}
        primaryCTA={RUN}
        secondaryCTA={{ href: "/docs/audit", label: "Read the guide" }}
      />
      <HowItWorks steps={AUDIT_STEPS} />
      <section className="fh-product-band-2 speakable-features">
        <div className="fh-mk-wrap">
          <SectionHeading>What the Audit Covers</SectionHeading>
          <ul role="list" className="fh-name-rows">
            {AUDIT_SCOPES.map(({ title, desc }) => (
              <li key={title}>
                <div className="fh-mb-2 fh-body fh-medium fh-text">{title}</div>
                <p className="fh-copy fh-soft">{desc}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>
      <FeatureBlocks blocks={[{ ...AUDIT_BLOCKS.history, ui: <AuditHistoryPreview /> }]} />
      <ProductFAQ name="audit-faq" faqs={AUDIT_FAQS} />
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
