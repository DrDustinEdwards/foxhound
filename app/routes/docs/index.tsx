import { Arrow } from "~/components/home-parts";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { Link } from "capsomer/react/link";

import { MarketingPageHeader } from "~/components/marketing-page-header";
import { DOC_GUIDES } from "~/lib/marketing/docs-content";
import { docsItemListJsonLd } from "~/lib/seo/jsonld";
import { SUPPORT_EMAIL } from "~/lib/constants";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { pageMeta } from "~/lib/seo/meta";

// Capsomer's tokens and the amber family (capbase layer), which the panel, the accent text and the focus ring read. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

import type { Route } from "./+types/index";
import "~/docs.css";
import "~/products.css";

// The /docs index: the shared page header, the five guides as plain rows (name beside its line), then the two cross-links. Guide titles and descriptions come from app/lib/marketing/docs-content.ts.

export function meta({ loaderData }: Route.MetaArgs) {
  // The hub as a LIST, so a crawler reading /docs gets the set rather than five pages it has to discover by link-following. Derived from DOC_GUIDES in render order, so a sixth guide joins it by construction.
  return pageMeta(
    loaderData,
    {
      title: "User Guides: Setup, Recovery, and Disputes",
      description:
        "User guides for Foxhound: platform setup, recovery, disputes, and intelligence.",
      path: "/docs",
      pageType: "CollectionPage",
    },
    (url) => [docsItemListJsonLd(url, DOC_GUIDES)],
  );
}

export const loader = siteUrlLoader;

export default function DocsIndexPage() {
  return (
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader title="Documentation" subtext="One guide for each part of Foxhound." />
      <div className="fh-mk-body fh-mk-body-wide">
        <ul className="fh-name-rows">
          {DOC_GUIDES.map((guide) => (
            <li key={guide.slug}>
              <h2 className="fh-item-title fh-medium">
                <Link to={`/docs/${guide.slug}`}>
                  {guide.title} <Arrow />
                </Link>
              </h2>
              <p className="fh-body fh-relaxed fh-soft">{guide.description}</p>
            </li>
          ))}
        </ul>

        <div className="cap-cluster fh-docs-block fh-small" data-gap="6">
          <Link to="/features" className={CROSS_LINK}>
            See all features <Arrow />
          </Link>
          <Link to="/pricing" className={CROSS_LINK}>
            View pricing <Arrow />
          </Link>
        </div>

        {/* The support address, so a reader who did not find the answer here
            has the next step on the same page (parity audit, 2026-11-10). */}
        <p className="fh-mt-6 fh-small fh-soft">
          Not covered here? Email{" "}
          <a href={`mailto:${SUPPORT_EMAIL}`} className={CROSS_LINK}>
            {SUPPORT_EMAIL}
          </a>{" "}
          with your account email and the Stripe invoice or payment ID.
        </p>
      </div>
    </div>
  );
}

const CROSS_LINK = "fh-hover-group fh-mk-fade-link fh-brand";

export const headers = () => publicPageHeaders();
