import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { Link } from "capsomer/react/link";

import { Arrow } from "~/components/home-parts";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { PUBLIC_TOOLS, TOOLS_PATH } from "~/lib/tools/catalog";
import { toolsItemListJsonLd } from "~/lib/seo/jsonld";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { pageMeta } from "~/lib/seo/meta";

import "capsomer/panel.css";
import "~/site-header.css";
import "~/products.css";

import type { Route } from "./+types/index";

// /tools. Four free tools, linked from the footer. No account, no signup.

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(
    loaderData,
    {
      title: "Free Stripe tools",
      description:
        "Free Stripe tools: a statement descriptor checker, a chargeback rebuttal letter, a dunning email sequence, and decline code search. No signup.",
      path: TOOLS_PATH,
      pageType: "CollectionPage",
    },
    (url) => [
      toolsItemListJsonLd(
        url,
        PUBLIC_TOOLS.map((tool) => ({
          name: tool.title,
          description: tool.description,
          path: tool.path,
        })),
      ),
    ],
  );
}

export const loader = siteUrlLoader;

export default function ToolsIndexPage() {
  return (
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader
        title="Free Stripe tools"
        subtext="Four tools for statement descriptors, dispute letters, dunning emails, and decline codes. They run in the browser. Foxhound does the same jobs from the charges on a connected account; these pages do not see that account."
      />
      <div className="fh-mk-body">
        <div className="fh-mk-cards-2">
          {PUBLIC_TOOLS.map((tool) => (
            <Link key={tool.path} to={tool.path} className="fh-mk-card cap-panel fh-hover-group">
              <div className="cap-panel-body">
                <div>
                  <div className="fh-products-block fh-item-title fh-medium fh-text">
                    {tool.heading}
                  </div>
                  <div className="fh-mb-4 fh-small fh-relaxed fh-soft">{tool.description}</div>
                  <div className="fh-small fh-brand">
                    Open <Arrow />
                  </div>
                </div>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
