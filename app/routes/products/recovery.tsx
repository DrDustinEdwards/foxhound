import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";

import { RecoverySampleReceipt } from "~/components/hero-receipts";
import { AUDIT_CTA, ProductPage } from "~/components/product-sections-cap";
import {
  CategorySequencePreview,
  DashboardPreview,
  PaymentsPreview,
} from "~/components/recovery-previews";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import {
  RECOVERY_BLOCKS,
  RECOVERY_BOTTOM_CTA,
  RECOVERY_FAQS,
  RECOVERY_HERO,
  RECOVERY_META_DESCRIPTION,
  RECOVERY_PRICING,
  RECOVERY_SECTION_LABEL,
  RECOVERY_STEPS,
} from "~/lib/marketing/recovery-copy";
import { getRecoveryPreview } from "~/lib/marketing/recovery-preview.server";
import { siteUrl } from "~/lib/seo/jsonld";
import { productMeta } from "~/lib/marketing/product-meta";

import type { Route } from "./+types/recovery";
import "~/products.css";
// The payments preview (recovery-previews.tsx) draws Capsomer's table; /features uses that module too but
// draws no table, so the stylesheet loads here rather than with the module.
import "capsomer/table.css";

// The Recovery spoke, in order: the hero, How it works, three feature blocks (the schedule chart; the dashboard; the payments table), Pricing, Questions and the closing block (product-sections-cap.tsx). Every product fact is read from the engine (lib/marketing/recovery-copy.ts). The previews draw the demo account's rows as its dashboard reads them, never a merchant's (lib/marketing/recovery-preview.server.ts). The path is /product/recovery.

export function meta({ loaderData }: Route.MetaArgs) {
  return productMeta(loaderData, "Recovery", RECOVERY_META_DESCRIPTION);
}

export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  return { siteUrl: siteUrl(env), preview: await getRecoveryPreview(env, Date.now()) };
}

export default function RecoveryProductPage({ loaderData }: Route.ComponentProps) {
  const { preview } = loaderData;
  const { categories, dashboard, payments } = RECOVERY_BLOCKS;

  return (
    <ProductPage
      spoke="recovery"
      hero={{ ...RECOVERY_HERO, aside: <RecoverySampleReceipt /> }}
      steps={RECOVERY_STEPS}
      sectionLabel={RECOVERY_SECTION_LABEL}
      blocks={[
        {
          title: categories.title,
          body: (
            <>
              {categories.bodyBefore}{" "}
              <a href={categories.linkHref} rel="external">
                {categories.linkText}
              </a>{" "}
              {categories.bodyAfter}
            </>
          ),
          ui: <CategorySequencePreview />,
        },
        {
          title: dashboard.title,
          body: dashboard.body,
          ui: <DashboardPreview preview={preview} />,
        },
        {
          title: payments.title,
          body: payments.body,
          ui: <PaymentsPreview preview={preview} />,
        },
      ]}
      pricing={RECOVERY_PRICING}
      faqs={RECOVERY_FAQS}
      closing={RECOVERY_BOTTOM_CTA}
      cta={AUDIT_CTA}
    />
  );
}

// Five minutes at the edge and nothing stale after it: the previews are the demo's figures, which move with the clock and
// with the daily reseed, so a copy stored for the usual day would disagree with the demo it links to.
export const headers = () => publicPageHeaders({ freshSeconds: 300, staleSeconds: 0 });
