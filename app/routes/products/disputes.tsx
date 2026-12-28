import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";

import { DashboardPreview, DisputeTablePreview } from "~/components/disputes-previews";
import { ExtensionPicture } from "~/components/extension-picture";
import { DisputePanel } from "~/components/home-parts";
import { INSTALL_CTA, ProductPage } from "~/components/product-sections-cap";
import { Link } from "capsomer/react/link";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import {
  DISPUTES_BLOCKS,
  DISPUTES_BOTTOM_CTA,
  DISPUTES_EXTENSION,
  DISPUTES_FAQS,
  DISPUTES_HERO,
  DISPUTES_META_DESCRIPTION,
  DISPUTES_PRICING,
  DISPUTES_STEPS,
} from "~/lib/marketing/disputes-copy";
import { getDisputesPreview } from "~/lib/marketing/disputes-preview.server";
import { siteUrl } from "~/lib/seo/jsonld";
import { productMeta } from "~/lib/marketing/product-meta";

import type { Route } from "./+types/disputes";
import "~/products.css";

// The Disputes product page. Facts are read from the engine (lib/marketing/disputes-copy.ts); previews draw the demo seed, never a merchant's rows.

export function meta({ loaderData }: Route.MetaArgs) {
  return productMeta(loaderData, "Disputes", DISPUTES_META_DESCRIPTION);
}

export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  return { siteUrl: siteUrl(env), preview: await getDisputesPreview(env, Date.now()) };
}

export default function DisputesProductPage({ loaderData }: Route.ComponentProps) {
  const { preview } = loaderData;
  const { dashboard, evidence } = DISPUTES_BLOCKS;

  return (
    <ProductPage
      spoke="disputes"
      hero={DISPUTES_HERO}
      steps={DISPUTES_STEPS}
      picture={<DisputePanel caption="Sample data" />}
      blocks={[
        {
          title: dashboard.title,
          body: dashboard.body,
          ui: <DashboardPreview preview={preview} />,
          tallLabel: "Disputes dashboard preview",
        },
        {
          title: evidence.title,
          body: evidence.body,
          ui: <DisputeTablePreview preview={preview} />,
          tallLabel: "Dispute table preview",
        },
        {
          title: DISPUTES_EXTENSION.title,
          body: (
            <>
              {DISPUTES_EXTENSION.body}{" "}
              <Link to="/tools/dispute-evidence-extension">See the Chrome extension</Link>
            </>
          ),
          ui: (
            <ExtensionPicture
              name="capture"
              alt="A cancellation policy page in Chrome, with the extension beside it"
            />
          ),
        },
      ]}
      pricing={DISPUTES_PRICING}
      faqs={DISPUTES_FAQS}
      closing={DISPUTES_BOTTOM_CTA}
      cta={INSTALL_CTA}
    />
  );
}

// The previews are the demo's figures, which move with the clock and the daily reseed.
export const headers = () => publicPageHeaders({ freshSeconds: 300, staleSeconds: 0 });
