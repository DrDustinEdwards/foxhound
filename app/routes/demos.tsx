import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { ButtonLink } from "capsomer/react/link";

import { DashboardPreview as DisputesDashboard } from "~/components/disputes-previews";
import { Closing, PictureRows, SamplePicture } from "~/components/home-parts";
import { DashboardPreview as IntelligenceDashboard } from "~/components/intelligence-previews";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { DashboardPreview as RecoveryDashboard } from "~/components/recovery-previews";
import { getDisputesPreview } from "~/lib/marketing/disputes-preview.server";
import { getIntelligencePreview } from "~/lib/marketing/intelligence-preview.server";
import { getRecoveryPreview } from "~/lib/marketing/recovery-preview.server";
import { siteUrl } from "~/lib/seo/jsonld";
import { pageMeta } from "~/lib/seo/meta";

import "capsomer/panel.css";
import "capsomer/button.css";
// Capsomer's tokens and the amber family (capbase layer), which the panel, the button and the focus ring read. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

import type { Route } from "./+types/demos";
import "~/products.css";

// The demo ENTRY point: each link is a real anchor into the REAL app surface for that product, each its own GET route under /demos/* (app/routes/demos/) that seeds and sets the demo cookie server-side before redirecting to a seeded, read-only demo account (the app-shell middleware injects a demo membership and blocks every write). Bookmarkable anchors (nofollow, and /demos/ is disallowed in robots.txt). Each row shows that product's dashboard drawn from the demo account's own figures.

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(loaderData, {
    title: "Live Demo",
    description:
      "Explore the real Foxhound app with a full sample account: recovery sequences, dispute review and MRR intelligence. No signup needed.",
    path: "/demos",
  });
}

export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const now = Date.now();
  const [recovery, disputes, intelligence] = await Promise.all([
    getRecoveryPreview(env, now),
    getDisputesPreview(env, now),
    getIntelligencePreview(env, now),
  ]);
  return { siteUrl: siteUrl(env), recovery, disputes, intelligence };
}

export default function DemosPage({ loaderData }: Route.ComponentProps) {
  const row = (name: string, text: string, picture: React.ReactNode) => ({
    name,
    text,
    link: { to: `/demos/${name.toLowerCase()}`, label: `Open the ${name} demo`, rel: "nofollow" },
    picture: <SamplePicture>{picture}</SamplePicture>,
  });
  return (
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader
        title="Demos"
        subtext="Each one opens the app on a sample account of 200 customers."
      />
      <div className="fh-mk-body fh-mk-body-wide">
        <PictureRows
          stacked
          rows={[
            row(
              "Recovery",
              "Failed payments, their sequences, and what came back.",
              <RecoveryDashboard preview={loaderData.recovery} />,
            ),
            row(
              "Disputes",
              "Open chargebacks and the evidence drafted for each.",
              <DisputesDashboard preview={loaderData.disputes} />,
            ),
            row(
              "Intelligence",
              "A health score for every customer and the MRR at risk.",
              <IntelligenceDashboard preview={loaderData.intelligence} />,
            ),
          ]}
        />
      </div>
      <Closing
        title="Look Around the Whole App"
        text="It runs on sample data and needs no account."
        actions={
          <ButtonLink to="/demos/dashboard" rel="nofollow" variant="primary" size="lg">
            Open the whole app
          </ButtonLink>
        }
      />
    </div>
  );
}

// Five minutes at the edge and nothing stale after it: the pictures are the demo's figures, which move with the daily reseed.
export const headers = () => publicPageHeaders({ freshSeconds: 300, staleSeconds: 0 });
