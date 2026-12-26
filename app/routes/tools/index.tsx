import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { Link } from "capsomer/react/link";

import { Arrow } from "~/components/home-parts";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { PUBLIC_TOOLS, TOOLS_PATH } from "~/lib/tools/catalog";
import { toolsItemListJsonLd } from "~/lib/seo/jsonld";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { pageMeta } from "~/lib/seo/meta";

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
        subtext="Each tool runs in your browser. No account is needed."
      />
      <div className="fh-mk-body fh-mk-body-wide">
        <ul className="fh-name-rows">
          {PUBLIC_TOOLS.map((tool) => (
            <li key={tool.path}>
              <h2 className="fh-item-title fh-medium">
                <Link to={tool.path}>
                  {tool.heading} <Arrow />
                </Link>
              </h2>
              <p className="fh-body fh-relaxed fh-soft">{tool.description}</p>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
