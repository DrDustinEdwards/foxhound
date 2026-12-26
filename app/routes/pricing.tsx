import { pageMeta } from "~/lib/seo/meta";
import { Icon, iconArrowRight } from "capsomer/react/icons";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { Faq } from "capsomer/react/faq";
import { Link } from "capsomer/react/link";
import { PriceCard, PriceGrid } from "capsomer/react/price-card";
import "capsomer/hero.css";

import { ClosingButtons } from "~/components/home-parts";
import { SectionHeading } from "~/components/product-sections-cap";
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
// Capsomer's tokens and the amber family (capbase layer), which the panel, the button, the accent text and the focus ring read. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

import type { Route } from "./+types/pricing";
import "~/pricing.css";
import "~/products.css";

// /pricing. Card names and FAQ questions are h2 and h3 (not plain divs), so a screen reader can move between the plans and the questions; the page keeps one h1 and never skips a level. Copy, and every number in it, read from the engine constants, are in lib/marketing/pricing-copy.ts.

export function meta({ loaderData }: Route.MetaArgs) {
  // JSON-LD: a WebPage whose SpeakableSpecification points at the cards and FAQ sections by the classes on them. Every URL comes from the loader's siteUrl.
  return pageMeta(
    loaderData,
    {
      title: "Pricing: pay only for payments Foxhound recovers",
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
    // Capsomer's amber family with Foxhound's neutrals.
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
                  // The destination is products.ts's.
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
        <SectionHeading>Questions</SectionHeading>
        <div className="fh-product-wrap-4">
          <Faq variant="cards" name="pricing" items={PRICING_FAQS} />
        </div>
        <ClosingButtons className="fh-pricing-buttons" />
      </section>
    </div>
  );
}

export const headers = () => publicPageHeaders();
