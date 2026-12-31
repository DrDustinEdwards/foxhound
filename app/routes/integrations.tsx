import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { Link } from "capsomer/react/link";
import { Pill } from "capsomer/react/status";

import { Arrow } from "~/components/home-parts";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { INTEGRATION_GROUPS, INTEGRATIONS_PATH } from "~/lib/integrations/directory";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { pageMeta } from "~/lib/seo/meta";

import "~/site-header.css";
import "capsomer/status.css";
import "~/products.css";

import type { Route } from "./+types/integrations";

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(loaderData, {
    title: "Integrations for Stripe Recovery and Disputes",
    description:
      "Use Foxhound from the Stripe Dashboard, Slack, Chrome, AI apps, and your own code with webhooks and an API.",
    path: INTEGRATIONS_PATH,
    pageType: "CollectionPage",
  });
}

export const loader = siteUrlLoader;

export default function IntegrationsPage() {
  return (
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader title="Integrations" subtext="Use Foxhound where you already work." />
      <div className="fh-mk-body fh-mk-body-wide">
        {INTEGRATION_GROUPS.map((group) => (
          <section key={group.heading} className="fh-integration-group">
            <h2 className="cap-label fh-mono fh-soft">{group.heading}</h2>
            <ul className="fh-integration-row">
              {group.items.map((item) => (
                <li key={item.name}>
                  <h3 className="fh-item-title fh-medium">
                    {item.to ? (
                      <Link to={item.to}>
                        {item.name} <Arrow />
                      </Link>
                    ) : (
                      <>
                        {item.name} <Pill variant="tag">In review</Pill>
                      </>
                    )}
                  </h3>
                  <p className="fh-body fh-relaxed fh-soft">{item.description}</p>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
