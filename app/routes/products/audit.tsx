import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";

import { AISummaryPreview, AuditHistoryPreview, AuditScopeCard } from "~/components/audit-previews";
import { SamplePicture } from "~/components/home-parts";
import { AUDIT_CTA, ProductPage } from "~/components/product-sections-cap";
import {
  AUDIT_BLOCKS,
  AUDIT_BOTTOM_CTA,
  AUDIT_FAQS,
  AUDIT_HERO,
  AUDIT_META_DESCRIPTION,
  AUDIT_PRICING,
  AUDIT_STEPS,
} from "~/lib/marketing/audit-copy";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { productMeta } from "~/lib/marketing/product-meta";

import type { Route } from "./+types/audit";
import "~/products.css";

// The Audit spoke, in order: the hero, How it works, three feature blocks (the scope card, plain; the AI summary, lifted; the audit history, plain), Pricing, Questions and the closing block (product-sections-cap.tsx, audit-previews.tsx). Every product fact is read from the engine (lib/marketing/audit-copy.ts). No chart here. The path is /product/audit.

export function meta({ loaderData }: Route.MetaArgs) {
  return productMeta(loaderData, "Audit", AUDIT_META_DESCRIPTION);
}

export const loader = siteUrlLoader;

export default function AuditProductPage() {
  return (
    <ProductPage
      spoke="audit"
      hero={AUDIT_HERO}
      steps={AUDIT_STEPS}
      picture={
        <SamplePicture>
          <div className="cap-panel">
            <AISummaryPreview />
          </div>
        </SamplePicture>
      }
      blocks={[
        { ...AUDIT_BLOCKS.scopes, ui: <AuditScopeCard /> },
        { ...AUDIT_BLOCKS.history, ui: <AuditHistoryPreview /> },
      ]}
      pricing={AUDIT_PRICING}
      faqs={AUDIT_FAQS}
      closing={AUDIT_BOTTOM_CTA}
      cta={AUDIT_CTA}
    />
  );
}

export const headers = () => publicPageHeaders();
