import { ScheduleChart } from "~/components/route-lines";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";

import { InvoicePanel } from "~/components/home-parts";
import { INSTALL_CTA, ProductPage } from "~/components/product-sections-cap";
import { DashboardPreview, PaymentsPreview } from "~/components/recovery-previews";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import {
  RECOVERY_BLOCKS,
  RECOVERY_BOTTOM_CTA,
  RECOVERY_FAQS,
  RECOVERY_HERO,
  RECOVERY_META_DESCRIPTION,
  RECOVERY_PRICING,
  RECOVERY_STEPS,
} from "~/lib/marketing/recovery-copy";
import { getRecoveryPreview } from "~/lib/marketing/recovery-preview.server";
import { siteUrl } from "~/lib/seo/jsonld";
import { productMeta } from "~/lib/marketing/product-meta";

import type { Route } from "./+types/recovery";
import "~/products.css";
// recovery-previews.tsx draws Capsomer's table; /features uses that module but no table, so the CSS loads here.
import "capsomer/table.css";

// The Recovery product page. Facts are read from the engine (lib/marketing/recovery-copy.ts); previews draw the demo seed, never a merchant's rows.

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
      hero={RECOVERY_HERO}
      steps={RECOVERY_STEPS}
      picture={<InvoicePanel caption="Sample data" />}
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
          ui: <ScheduleChart />,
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
          tallLabel: "Failed payments preview",
        },
      ]}
      pricing={RECOVERY_PRICING}
      faqs={RECOVERY_FAQS}
      closing={RECOVERY_BOTTOM_CTA}
      cta={INSTALL_CTA}
    />
  );
}

// The previews are the demo's figures, which move with the clock and the daily reseed.
export const headers = () => publicPageHeaders({ freshSeconds: 300, staleSeconds: 0 });
