import { pageMeta } from "~/lib/seo/meta";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { CtaBand } from "capsomer/react/cta-band";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { Link } from "capsomer/react/link";
import { Table } from "capsomer/react/table";
import "capsomer/cta-band.css";
import "capsomer/hero.css";

import { ConnectStripeAction } from "~/components/marketing-card";
import {
  PRICING_CARDS,
  PRICING_FAQS,
  PRICING_META_DESCRIPTION,
} from "~/lib/marketing/pricing-copy";
import { PRODUCTS } from "~/lib/marketing/products";
import { speakableWebPageJsonLd } from "~/lib/seo/jsonld";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";

import "capsomer/button.css";
import "capsomer/table.css";
// Capsomer's tokens and the amber family (capbase layer), which the panel, the button, the accent text and the focus ring read. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

import type { Route } from "./+types/pricing";
import "~/pricing.css";

// /pricing. One table of the four products; each product's name is an h2, so a screen reader can move between them, and the page keeps one h1. Copy, and every number in it, read from the engine constants, are in lib/marketing/pricing-copy.ts.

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

      <section className="fh-mk-body fh-mk-body-wide speakable-pricing-cards">
        <Table caption="Foxhound's products and fees" captionHidden reflow className="fh-mk-blocks">
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col">Fee</th>
              <th scope="col">What it is</th>
              <th scope="col">Included</th>
            </tr>
          </thead>
          <tbody>
            {PRICING_CARDS.map((card) => (
              <tr key={card.id} id={card.id}>
                <th scope="row" data-label="Product">
                  <h2 className="fh-item-title fh-semibold">
                    <Link to={PRODUCTS[card.id].href}>{card.name}</Link>
                  </h2>
                </th>
                <td data-label="Fee">
                  <span className="fh-pricing-fee fh-mono fh-medium fh-text">{card.price}</span>
                  {card.priceLabel ? (
                    <span className="fh-line fh-small fh-soft">{card.priceLabel}</span>
                  ) : null}
                </td>
                <td data-label="What it is">
                  <p className="fh-pricing-measure fh-small fh-soft">{card.description}</p>
                </td>
                <td data-label="Included">
                  <ul className="fh-contact-list fh-small fh-soft">
                    {card.features.map((feature) => (
                      <li key={feature}>{feature}</li>
                    ))}
                  </ul>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
        <p className="fh-mt-5 fh-small fh-soft">
          Multiple Stripe accounts supported at the same per-account rate.
        </p>
      </section>

      <section className="fh-mk-band speakable-pricing-faq">
        <div className="fh-mk-wrap fh-mk-ruled">
          <h2 className="fh-mb-6 fh-section fh-semibold fh-text">Questions</h2>
          {/* Every answer visible; the home page keeps the accordion. */}
          <dl className="fh-mk-rows">
            {PRICING_FAQS.map((faq) => (
              <div key={faq.question} className="fh-pricing-qa">
                <dt className="fh-item-title fh-medium fh-text">{faq.question}</dt>
                <dd className="fh-copy fh-soft">{faq.answer}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <CtaBand
        quiet
        className="fh-closing-band"
        title="Start recovering what your Stripe account is losing"
        actions={<ConnectStripeAction />}
      >
        Install the Foxhound app from Stripe and it starts on your next failed payment or dispute.
        You pay only on what it recovers or wins.
      </CtaBand>
    </div>
  );
}

export const headers = () => publicPageHeaders();
