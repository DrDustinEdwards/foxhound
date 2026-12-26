import { Icon, iconArrowRight } from "capsomer/react/icons";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { ButtonLink, Link } from "capsomer/react/link";
import { STRIPE_APP_LISTING_URL } from "~/lib/constants";
import "capsomer/button.css";

import { AISummaryPreview } from "~/components/audit-previews";
import { DisputePanel, H2, InvoicePanel, SamplePicture } from "~/components/home-parts";
import { ChurnBandsPreview } from "~/components/intelligence-previews";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { intelligencePreviewLoader } from "~/lib/marketing/intelligence-preview.server";
import { PRODUCT_ORDER, PRODUCTS, type ProductKey } from "~/lib/marketing/products";
import { HUB_COPY } from "~/lib/marketing/products-hub";
import { pageMeta } from "~/lib/seo/meta";

import "capsomer/panel.css";
// Capsomer's tokens and the amber family (capbase layer), which the panel, the accent text and the focus ring read. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

import type { Route } from "./+types/index";
import "~/products.css";

// The /products hub: four rows, each product's name, line, price and link beside a picture of it. Every number is read from Foxhound's pricing constants (lib/marketing/products-hub.ts). Spoke hrefs come from lib/marketing/products.ts (/product/*).

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(loaderData, {
    title: "Recovery, disputes and churn tools for Stripe",
    description:
      "Audit, Recovery, Disputes, and Intelligence recover failed Stripe payments, fight chargebacks, and predict customer churn.",
    path: "/products",
    pageType: "CollectionPage",
  });
}

export const loader = intelligencePreviewLoader;

export default function ProductsIndexPage({ loaderData }: Route.ComponentProps) {
  // Each product beside a picture of it: the app's panel in Stripe, or the product's own screen.
  const pictures: Record<ProductKey, React.ReactNode> = {
    audit: (
      <SamplePicture>
        <div className="cap-panel">
          <AISummaryPreview />
        </div>
      </SamplePicture>
    ),
    recovery: <InvoicePanel caption="Sample data" />,
    disputes: <DisputePanel caption="Sample data" />,
    intelligence: (
      <SamplePicture>
        <ChurnBandsPreview preview={loaderData.preview} />
      </SamplePicture>
    ),
  };
  return (
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader title="Products" />
      <div className="fh-mk-body fh-mk-body-wide">
        <ul role="list" className="fh-products-rows">
          {PRODUCT_ORDER.map((key) => {
            const p = PRODUCTS[key];
            const copy = HUB_COPY[key];
            return (
              <li key={key}>
                <div>
                  <h2 className={`fh-mb-3 ${H2}`}>{p.name}</h2>
                  <p className="fh-mb-3 fh-copy fh-relaxed fh-soft">{copy.description}</p>
                  <p className="fh-mb-5 fh-body fh-medium fh-text">{copy.price}</p>
                  <Link to={p.href} className="fh-hover-group fh-body fh-brand">
                    See {p.name}{" "}
                    <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine fh-mk-arrow" />
                  </Link>
                </div>
                <div className="fh-products-picture">{pictures[key]}</div>
              </li>
            );
          })}
        </ul>
        <div className="fh-products-close">
          <ButtonLink href={STRIPE_APP_LISTING_URL} away variant="primary" size="lg">
            Install from Stripe
          </ButtonLink>
          <ButtonLink to="/audit" variant="secondary" size="lg">
            Free failed-payment audit
          </ButtonLink>
        </div>
      </div>
    </div>
  );
}

// Five minutes at the edge and nothing stale after it: the Intelligence picture is the demo's figures, which move with the daily reseed.
export const headers = () => publicPageHeaders({ freshSeconds: 300, staleSeconds: 0 });
