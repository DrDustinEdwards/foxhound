import type { ReactNode } from "react";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { pageMeta } from "~/lib/seo/meta";

// Capsomer's tokens and the amber family (capbase layer), which the links and the focus ring read. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

import type { Route } from "./+types/demos";
import "~/products.css";
import "~/flat-status.css";
import "capsomer/feature.css";
import "capsomer/panel.css";
import "capsomer/table.css";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { FeatureBlock, Features } from "capsomer/react/feature";
import { Link } from "capsomer/react/link";
import { DisputeTablePreview } from "~/components/disputes-previews";
import { CustomerTablePreview } from "~/components/intelligence-previews";
import { Arrow } from "~/components/home-parts";
import { DashboardPreview, PaymentsPreview } from "~/components/recovery-previews";
import { getDisputesPreview } from "~/lib/marketing/disputes-preview.server";
import { getIntelligencePreview } from "~/lib/marketing/intelligence-preview.server";
import { getRecoveryPreview } from "~/lib/marketing/recovery-preview.server";
import { siteUrl } from "~/lib/seo/jsonld";

// The demo ENTRY point: each card is a real anchor into the REAL app surface for that product, each its own GET route under /demos/* (app/routes/demos/) that seeds and sets the demo cookie server-side before redirecting to a seeded, read-only demo account (the app-shell middleware injects a demo membership and blocks every write). A real <Link>, so the served HTML carries bookmarkable anchors into the demo (nofollow, and /demos/ is disallowed in robots.txt); no <Form> fallback beside it. One row of four entry links: no product appears twice.

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(loaderData, {
    title: "Live demo",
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

const PRODUCT_ENTRIES = [
  {
    href: "/demos/dashboard",
    name: "Console",
    blurb: "Recovered revenue, recovery rate, and free MRR analytics at a glance.",
  },
  {
    href: "/demos/recovery",
    name: "Recovery",
    blurb: "Custom email sequences and silent retries on failed payments.",
  },
  {
    href: "/demos/disputes",
    name: "Disputes",
    blurb: "Evidence drafted for review, across won, lost, and needs-response states.",
  },
  {
    href: "/demos/intelligence",
    name: "Intelligence",
    blurb: "Every customer scored, MRR-at-risk exposure, and a monthly narrative.",
  },
] as const;

export default function DemosPage({ loaderData }: Route.ComponentProps) {
  const { recovery, disputes, intelligence } = loaderData;
  // Keyed by the entry's name, so the types refuse an entry without its preview.
  const previews: Record<(typeof PRODUCT_ENTRIES)[number]["name"], ReactNode> = {
    Console: <DashboardPreview preview={recovery} />,
    Recovery: <PaymentsPreview preview={recovery} />,
    Disputes: <DisputeTablePreview preview={disputes} />,
    Intelligence: <CustomerTablePreview preview={intelligence} />,
  };
  return (
    <>
      <MarketingPageHeader
        title="Demos"
        subtext="Each one opens the working app on a sample account of 200 customers. No sign-up, no Stripe connection."
      />

      <div
        className="fh-mk-body fh-mk-body-wide fh-cap fh-product-features fh-preview"
        data-cap-site="foxhound"
        data-family="amber"
      >
        <Features>
          {PRODUCT_ENTRIES.map((entry) => (
            <FeatureBlock
              key={entry.href}
              title={`${entry.name} demo`}
              body={
                <>
                  {entry.blurb}{" "}
                  <Link to={entry.href} rel="nofollow" className="fh-hover-group">
                    Open the {entry.name} demo <Arrow />
                  </Link>
                </>
              }
              media={previews[entry.name]}
              alignStart
            />
          ))}
        </Features>
      </div>
    </>
  );
}

// Five minutes at the edge, as the product pages: the previews are the demo's figures.
export const headers = () => publicPageHeaders({ freshSeconds: 300, staleSeconds: 0 });
