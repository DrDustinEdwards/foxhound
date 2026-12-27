import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";

import {
  ChurnBandsPreview,
  CustomerTablePreview,
  DashboardPreview,
} from "~/components/intelligence-previews";
import { AUDIT_CTA, ProductPage } from "~/components/product-sections-cap";
import {
  INTELLIGENCE_BOTTOM_CTA,
  INTELLIGENCE_FAQS,
  INTELLIGENCE_HERO,
  INTELLIGENCE_META_DESCRIPTION,
  INTELLIGENCE_PRICING,
  INTELLIGENCE_STEPS,
  intelligenceBlocks,
} from "~/lib/marketing/intelligence-copy";
import { intelligencePreviewLoader } from "~/lib/marketing/intelligence-preview.server";
import { productMeta } from "~/lib/marketing/product-meta";

import type { Route } from "./+types/intelligence";
import "~/products.css";

// The Intelligence product page. Previews draw the demo seed, never a merchant's rows.
// It does not claim Intelligence changes Recovery timing or computes dispute triage; the one timing change is the longer first win-back wait (winback-copy.ts, process.ts).

export function meta({ loaderData }: Route.MetaArgs) {
  return productMeta(loaderData, "Intelligence", INTELLIGENCE_META_DESCRIPTION);
}

export const loader = intelligencePreviewLoader;

export default function IntelligenceProductPage({ loaderData }: Route.ComponentProps) {
  const { preview } = loaderData;
  const { dashboard, score } = intelligenceBlocks(preview.dashboard.activeCustomers);

  return (
    <ProductPage
      spoke="intelligence"
      hero={INTELLIGENCE_HERO}
      steps={INTELLIGENCE_STEPS}
      picture={<ChurnBandsPreview preview={preview} />}
      blocks={[
        { ...dashboard, ui: <DashboardPreview preview={preview} /> },
        { ...score, ui: <CustomerTablePreview preview={preview} /> },
      ]}
      pricing={INTELLIGENCE_PRICING}
      faqs={INTELLIGENCE_FAQS}
      closing={INTELLIGENCE_BOTTOM_CTA}
      cta={AUDIT_CTA}
    />
  );
}

// The previews are the demo's figures, which move with the clock and the daily reseed.
export const headers = () => publicPageHeaders({ freshSeconds: 300, staleSeconds: 0 });
