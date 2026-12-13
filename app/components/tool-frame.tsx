import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { ButtonLink } from "capsomer/react/link";

import { CTA_BUTTON } from "~/components/marketing-card";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { TOOLS_INDEX_PATH, type ToolPage } from "~/lib/marketing/tools/catalog";
import { organizationJsonLd, webApplicationJsonLd } from "~/lib/seo/jsonld";
import { pageMeta } from "~/lib/seo/meta";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";

import "capsomer/button.css";
import "capsomer/copy.css";
import "capsomer/field.css";
import "capsomer/panel.css";
import "capsomer/select.css";
import "~/site-header.css";
import "~/tools.css";

export const toolLoader = siteUrlLoader;

export const toolHeaders = () => publicPageHeaders();

export function toolMeta(loaderData: { siteUrl: string } | undefined, page: ToolPage) {
  return pageMeta(
    loaderData,
    { title: page.title, description: page.description, path: page.path },
    (url) => [
      organizationJsonLd(url),
      webApplicationJsonLd(url, {
        name: page.title,
        description: page.description,
        path: page.path,
      }),
    ],
  );
}

export function ToolHeader({ title, subtext }: { title: string; subtext: string }) {
  return (
    <MarketingPageHeader
      trail={[{ label: "Free tools", href: TOOLS_INDEX_PATH }, { label: title }]}
      title={title}
      subtext={subtext}
    />
  );
}

export function ToolFollowup({
  title,
  body,
  actionHref,
  actionLabel,
  more,
}: {
  title: string;
  body: string;
  actionHref: string;
  actionLabel: string;
  more: React.ReactNode;
}) {
  return (
    <div className="cap-panel">
      <div className="cap-panel-body">
        <div className="cap-stack" data-gap="4">
          <h2 className="fh-subhead fh-medium fh-text">{title}</h2>
          <p className="fh-body fh-relaxed fh-soft">{body}</p>
          <div>
            <ButtonLink to={actionHref} className={CTA_BUTTON} variant="primary" size="lg">
              {actionLabel}
            </ButtonLink>
          </div>
          <p className="fh-small fh-soft">{more}</p>
        </div>
      </div>
    </div>
  );
}
