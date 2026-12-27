import { pageMeta } from "~/lib/seo/meta";
import { Icon, iconArrowRight } from "capsomer/react/icons";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { Link } from "capsomer/react/link";
import { PriceCard, PriceGrid } from "capsomer/react/price-card";
import "capsomer/hero.css";

import { Closing, Questions } from "~/components/home-parts";
import {
  PRICING_CARDS,
  PRICING_FAQS,
  PRICING_META_DESCRIPTION,
} from "~/lib/marketing/pricing-copy";
import { PRODUCTS } from "~/lib/marketing/products";
import { speakableWebPageJsonLd } from "~/lib/seo/jsonld";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";

import "capsomer/panel.css";
import "capsomer/button.css";
import "capsomer/price-card.css";
// Capsomer's tokens and the amber family, imported so the page is whole under any layout.
import "~/site-header.css";

import type { Route } from "./+types/pricing";
import "~/pricing.css";
import "~/products.css";

// /pricing. Card names and FAQ questions are h2 and h3 so a screen reader can move between them. Copy, and every number in it, is in lib/marketing/pricing-copy.ts.

export function meta({ loaderData }: Route.MetaArgs) {
  // The Speakable selectors are classes on the card and FAQ sections.
  return pageMeta(
    loaderData,
    {
      title: "Pricing: Pay Only for Payments Foxhound Recovers",
      description: PRICING_META_DESCRIPTION,
      path: "/pricing",
    },
    (url) => [
      speakableWebPageJsonLd(url, {
        path: "/pricing",
        selectors: [".speakable-pricing-cards", ".speakable-pricing-faq"],
      }),
    ],
  );
}

export const loader = siteUrlLoader;

export default function PricingPage() {
  return (
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader title="Pricing" />

      <section className="fh-pricing-band speakable-pricing-cards">
        <div className="fh-pricing-wrap">
          <PriceGrid label="Plans">
            {PRICING_CARDS.map((card) => (
              <PriceCard
                key={card.id}
                id={card.id}
                headingLevel="h2"
                name={card.name}
                price={card.price}
                label={card.priceLabel || "\u00a0"}
                text={card.description}
                points={card.features}
                action={
                  <Link
                    to={PRODUCTS[card.id].href}
                    className="fh-mk-fade-link fh-pricing-link fh-hover-group fh-small fh-brand"
                  >
                    See {card.name}{" "}
                    <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine fh-mk-arrow" />
                  </Link>
                }
              />
            ))}
          </PriceGrid>
        </div>
      </section>

      <p className="fh-pricing-text-2 fh-small fh-soft">
        Each Stripe account is billed at the same rate. There is no contract. You can stop at any
        time by disconnecting Stripe.
      </p>
      <section className="fh-pricing-wrap fh-pricing-close speakable-pricing-faq">
        <Questions name="pricing" items={PRICING_FAQS} />
      </section>
      <Closing />
    </div>
  );
}

export const headers = () => publicPageHeaders();
