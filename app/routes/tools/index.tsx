import { Icon, iconArrowRight } from "capsomer/react/icons";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { Link } from "capsomer/react/link";

import { CARD } from "~/components/marketing-card";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import {
  TOOL_PAGES,
  TOOLS_INDEX_DESCRIPTION,
  TOOLS_INDEX_PATH,
  TOOLS_INDEX_TITLE,
} from "~/lib/marketing/tools/catalog";
import { organizationJsonLd, toolsItemListJsonLd } from "~/lib/seo/jsonld";
import { pageMeta } from "~/lib/seo/meta";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";

import "capsomer/panel.css";
import "~/site-header.css";

import type { Route } from "./+types/index";

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(
    loaderData,
    {
      title: TOOLS_INDEX_TITLE,
      description: TOOLS_INDEX_DESCRIPTION,
      path: TOOLS_INDEX_PATH,
      pageType: "CollectionPage",
    },
    (url) => [
      organizationJsonLd(url),
      toolsItemListJsonLd(
        url,
        TOOL_PAGES.map((tool) => ({
          title: tool.title,
          description: tool.summary,
          path: tool.path,
        })),
      ),
    ],
  );
}

export const loader = siteUrlLoader;

export default function ToolsIndex() {
  return (
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader
        title={TOOLS_INDEX_TITLE}
        subtext="Four tools for Stripe merchants. No account, no signup, and no charge. Each one runs in your browser."
      />
      <div className="fh-mk-body">
        <div className="fh-mk-cards-2">
          {TOOL_PAGES.map((tool) => (
            <Link key={tool.path} to={tool.path} className={`${CARD} fh-hover-group`}>
              <div className="cap-panel-body">
                <div>
                  <div className="fh-mb-3 fh-item-title fh-medium fh-text">{tool.title}</div>
                  <p className="fh-mb-4 fh-small fh-relaxed fh-soft">{tool.summary}</p>
                  <div className="fh-small fh-brand">
                    Open tool{" "}
                    <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine fh-mk-arrow" />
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
