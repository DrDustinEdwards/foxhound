import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";

import {
  ChurnBandsPreview,
  CustomerTablePreview,
  DashboardPreview,
} from "~/components/intelligence-previews";
import { AUDIT_CTA, ProductPage } from "~/components/product-sections-cap";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import {
  INTELLIGENCE_BOTTOM_CTA,
  INTELLIGENCE_FAQS,
  INTELLIGENCE_HERO,
  INTELLIGENCE_META_DESCRIPTION,
  INTELLIGENCE_PRICING,
  INTELLIGENCE_SECTION_LABEL,
  INTELLIGENCE_STEPS,
  intelligenceBlocks,
} from "~/lib/marketing/intelligence-copy";
import { getIntelligencePreview } from "~/lib/marketing/intelligence-preview.server";
import { siteUrl } from "~/lib/seo/jsonld";
import { productMeta } from "~/lib/marketing/product-meta";

import type { Route } from "./+types/intelligence";
import "~/products.css";

// The Intelligence spoke, in order: the hero, How it works, three feature blocks (the dashboard, plain; the customer table, lifted; the churn bands, plain), Pricing, Questions and the closing block (product-sections-cap.tsx); the one chart is Enarratio's. Every product fact is read from the engine (lib/marketing/intelligence-copy.ts). The previews draw the demo account's seed, never a merchant's rows (lib/marketing/intelligence-preview.server.ts).
// This page does not claim Intelligence changes failed-payment Recovery timing or computes dispute triage. The FAQ says the one timing it does change: the first win-back email waits longer on an account with Intelligence (winback-copy.ts, process.ts). The path is /product/intelligence.

export function meta({ loaderData }: Route.MetaArgs) {
  return productMeta(loaderData, "Intelligence", INTELLIGENCE_META_DESCRIPTION);
}

export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  return { siteUrl: siteUrl(env), preview: await getIntelligencePreview(env, Date.now()) };
}

export default function IntelligenceProductPage({ loaderData }: Route.ComponentProps) {
  const { preview } = loaderData;
  const { dashboard, score, churn } = intelligenceBlocks(preview.dashboard.activeCustomers);

  return (
    <ProductPage
      spoke="intelligence"
      hero={INTELLIGENCE_HERO}
      steps={INTELLIGENCE_STEPS}
      sectionLabel={INTELLIGENCE_SECTION_LABEL}
      blocks={[
        { ...dashboard, ui: <DashboardPreview preview={preview} /> },
        { ...score, ui: <CustomerTablePreview preview={preview} />, lifted: true },
        { ...churn, ui: <ChurnBandsPreview preview={preview} /> },
      ]}
      pricing={INTELLIGENCE_PRICING}
      faqs={INTELLIGENCE_FAQS}
      closing={INTELLIGENCE_BOTTOM_CTA}
      cta={AUDIT_CTA}
    />
  );
}

// Five minutes at the edge and nothing stale after it: the previews are the demo's figures, which move with the clock and with the daily reseed.
export const headers = () => publicPageHeaders({ freshSeconds: 300, staleSeconds: 0 });
