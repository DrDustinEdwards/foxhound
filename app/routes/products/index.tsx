import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";

import { MarketingPageHeader } from "~/components/marketing-page-header";
import { PRODUCT_ORDER, PRODUCTS } from "~/lib/marketing/products";
import { HUB_COPY } from "~/lib/marketing/products-hub";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { pageMeta } from "~/lib/seo/meta";

// Capsomer's tokens and the amber family (capbase layer), which the links and the focus ring read. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

import type { Route } from "./+types/index";
import "~/products.css";
import { IndexRows } from "~/components/index-rows";

// The /products hub: four ruled rows. Every number is read from Foxhound's pricing constants (lib/marketing/products-hub.ts). Spoke hrefs come from lib/marketing/products.ts (/product/*).

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(loaderData, {
    title: "Recovery, disputes and churn tools for Stripe",
    description:
      "Audit, Recovery, Disputes, and Intelligence. Four products that recover failed Stripe payments, fight chargebacks, and predict customer churn.",
    path: "/products",
    pageType: "CollectionPage",
  });
}

export const loader = siteUrlLoader;

export default function ProductsIndexPage() {
  return (
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader title="Four products" />
      <div className="fh-mk-body fh-mk-body-wide">
        <IndexRows
          rows={PRODUCT_ORDER.map((key) => ({
            to: PRODUCTS[key].href,
            title: PRODUCTS[key].name,
            text: HUB_COPY[key].description,
            end: <span className="fh-mono fh-text">{HUB_COPY[key].price}</span>,
          }))}
        />
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
