import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { pageMeta } from "~/lib/seo/meta";

// Capsomer's tokens and the amber family (capbase layer), which the links and the focus ring read. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

import type { Route } from "./+types/demos";
import "~/products.css";
import { IndexRows } from "~/components/index-rows";

// The demo ENTRY point: each card is a real anchor into the REAL app surface for that product, each its own GET route under /demos/* (app/routes/demos/) that seeds and sets the demo cookie server-side before redirecting to a seeded, read-only demo account (the app-shell middleware injects a demo membership and blocks every write). A real <Link>, so the served HTML carries bookmarkable anchors into the demo (nofollow, and /demos/ is disallowed in robots.txt); no <Form> fallback beside it. One row of four entry links: no product appears twice.

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(loaderData, {
    title: "Live demo",
    description:
      "Explore the real Foxhound app with a full sample account: recovery sequences, dispute review and MRR intelligence. No signup needed.",
    path: "/demos",
  });
}

export const loader = siteUrlLoader;

const PRODUCT_ENTRIES = [
  {
    href: "/demos/dashboard",
    name: "Dashboard",
    blurb: "Recovered revenue, recovery rate, and free MRR analytics at a glance.",
  },
  {
    href: "/demos/recovery",
    name: "Recovery",
    blurb: "Custom email sequences and silent retries for a seeded account of 200 customers.",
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
];

export default function DemosPage() {
  return (
    <>
      <MarketingPageHeader
        title="The real product, with sample data"
        subtext="A seeded account of 200 customers. Nothing you do can change it."
      />

      <div
        className="fh-mk-body fh-mk-body-wide fh-cap"
        data-cap-site="foxhound"
        data-family="amber"
      >
        <IndexRows
          rows={PRODUCT_ENTRIES.map((entry) => ({
            to: entry.href,
            rel: "nofollow",
            title: `${entry.name} demo`,
            text: entry.blurb,
          }))}
        />
      </div>
    </>
  );
}

export const headers = () => publicPageHeaders();
