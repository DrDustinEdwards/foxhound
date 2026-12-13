import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";

import {
  DashboardPreview,
  DisputeTablePreview,
  NumbersPreview,
} from "~/components/disputes-previews";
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
import { disputesPreviewFor } from "~/lib/marketing/disputes-preview.server";
import { siteUrl } from "~/lib/seo/jsonld";
import { productMeta } from "~/lib/marketing/product-meta";

import type { Route } from "./+types/disputes";
import "~/products.css";

// The Disputes spoke, in order: the hero, How it works, three feature blocks (the disputes dashboard, tall; the numbers, lifted; the dispute table, tall), Pricing, Questions and the closing block (product-sections-cap.tsx). Every product fact is read from the engine (lib/marketing/disputes-copy.ts). The previews draw the demo account's seed, never a merchant's rows (lib/marketing/disputes-preview.server.ts). The path is /product/disputes.

const CONNECT = { href: "/connect", label: "Connect Stripe" };

export function meta({ loaderData }: Route.MetaArgs) {
  return productMeta(loaderData, "Disputes", DISPUTES_META_DESCRIPTION);
}

export function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  return { siteUrl: siteUrl(env), preview: disputesPreviewFor(Date.now()) };
}

export default function DisputesProductPage({ loaderData }: Route.ComponentProps) {
  const { preview } = loaderData;
  const { dashboard, numbers, evidence } = DISPUTES_BLOCKS;

  return (
    <ProductPage
      spoke="disputes"
      hero={DISPUTES_HERO}
      steps={DISPUTES_STEPS}
      sectionLabel={DISPUTES_SECTION_LABEL}
      blocks={[
        {
          title: dashboard.title,
          body: dashboard.body,
          ui: <DashboardPreview preview={preview} />,
          tallLabel: "Disputes dashboard preview",
        },
        {
          title: numbers.title,
          body: numbers.body,
          ui: <NumbersPreview preview={preview} />,
          lifted: true,
        },
        {
          title: evidence.title,
          body: evidence.body,
          ui: <DisputeTablePreview preview={preview} />,
          tallLabel: "Dispute table preview",
        },
      ]}
      pricing={DISPUTES_PRICING}
      faqs={DISPUTES_FAQS}
      closing={DISPUTES_BOTTOM_CTA}
      cta={CONNECT}
    />
  );
}

export const headers = () => publicPageHeaders();
