import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";

import {
  DashboardPreview,
  DisputeTablePreview,
  EvidencePreview,
} from "~/components/disputes-previews";
import { DisputeSampleReceipt } from "~/components/hero-receipts";
import { ProductPage } from "~/components/product-sections-cap";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import {
  DISPUTES_BLOCKS,
  DISPUTES_BOTTOM_CTA,
  DISPUTES_FAQS,
  DISPUTES_HERO,
  DISPUTES_META_DESCRIPTION,
  DISPUTES_PRICING,
  DISPUTES_SECTION_LABEL,
  DISPUTES_STEPS,
} from "~/lib/marketing/disputes-copy";
import { getDisputesPreview } from "~/lib/marketing/disputes-preview.server";
import { siteUrl } from "~/lib/seo/jsonld";
import { productMeta } from "~/lib/marketing/product-meta";

import type { Route } from "./+types/disputes";
import "~/products.css";

// The Disputes spoke, in order: the hero, How it works, two feature blocks (the disputes dashboard and the dispute table), Pricing, Questions and the closing block (product-sections-cap.tsx). Every product fact is read from the engine (lib/marketing/disputes-copy.ts). The previews draw the demo account's rows as its disputes page reads them, never a merchant's (lib/marketing/disputes-preview.server.ts). The path is /product/disputes.

const CONNECT = { href: "/connect", label: "Connect Stripe" };

export function meta({ loaderData }: Route.MetaArgs) {
  return productMeta(loaderData, "Disputes", DISPUTES_META_DESCRIPTION);
}

export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  return { siteUrl: siteUrl(env), preview: await getDisputesPreview(env, Date.now()) };
}

export default function DisputesProductPage({ loaderData }: Route.ComponentProps) {
  const { preview } = loaderData;
  const { dashboard, evidence, staged } = DISPUTES_BLOCKS;

  return (
    <ProductPage
      spoke="disputes"
      hero={{ ...DISPUTES_HERO, aside: <DisputeSampleReceipt /> }}
      steps={DISPUTES_STEPS}
      sectionLabel={DISPUTES_SECTION_LABEL}
      blocks={[
        {
          title: dashboard.title,
          body: dashboard.body,
          ui: <DashboardPreview preview={preview} />,
        },
        {
          title: evidence.title,
          body: evidence.body,
          ui: <DisputeTablePreview preview={preview} />,
        },
        ...(preview.evidence
          ? [
              {
                title: staged.title,
                body: staged.body,
                ui: <EvidencePreview evidence={preview.evidence} />,
              },
            ]
          : []),
      ]}
      pricing={DISPUTES_PRICING}
      faqs={DISPUTES_FAQS}
      closing={DISPUTES_BOTTOM_CTA}
      cta={CONNECT}
    />
  );
}

// Five minutes at the edge and nothing stale after it, as /product/recovery: the previews are the demo's figures.
export const headers = () => publicPageHeaders({ freshSeconds: 300, staleSeconds: 0 });
