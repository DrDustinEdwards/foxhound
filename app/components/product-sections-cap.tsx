import { FeatureBlock, Features } from "capsomer/react/feature";
import { Icon, iconArrowRight } from "capsomer/react/icons";
import { PriceCard, PriceGrid } from "capsomer/react/price-card";
import { Hero } from "capsomer/react/hero";
import { Link, ButtonLink } from "capsomer/react/link";
import { appLinkRel } from "~/lib/marketing/app-links";
import type { FaqItem } from "capsomer/react/faq";
import { Closing, H2, Questions } from "~/components/home-parts";
import { STRIPE_APP_LISTING_URL } from "~/lib/constants";

import "capsomer/feature.css";
import "capsomer/hero.css";
import "capsomer/panel.css";
import "capsomer/price-card.css";
import "capsomer/button.css";
// Capsomer's tokens and the amber family (capbase layer), which every part below reads. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

// The /product spoke page built from Capsomer's parts: six sections in the 1100px column, headings set as the home page sets them. The three paid spokes render ProductPage; /audit composes its own from the same parts. Card padding and button heights are set through Capsomer's own variables (--pad-card, --cap-btn-h), not by CSS laid over its parts.

interface CTA {
  href: string;
  label: string;
}

/** The amber button of a hero or a price card, at the size every page's big button is. */
function PrimaryLink({ cta }: { cta: CTA }) {
  return (
    <span className="fh-density" data-density="comfortable">
      {/* The Stripe App Marketplace listing is another site. */}
      {cta.href.startsWith("https://") ? (
        <ButtonLink href={cta.href} away variant="primary" size="lg">
          {cta.label}
        </ButtonLink>
      ) : (
        <ButtonLink to={cta.href} rel={appLinkRel(cta.href)} variant="primary" size="lg">
          {cta.label}
        </ButtonLink>
      )}
    </span>
  );
}

/** A section's name as its heading, as the home page sets one. */
export function SectionHeading({ children }: { children: React.ReactNode }) {
  return <h2 className={`fh-mb-7 ${H2}`}>{children}</h2>;
}

export function ProductHero({
  headline,
  sub,
  pricing,
  picture,
  primaryCTA,
  secondaryCTA,
}: {
  headline: string;
  sub: string;
  pricing: string;
  picture: React.ReactNode;
  primaryCTA: CTA;
  secondaryCTA: CTA;
}) {
  return (
    <div className="fh-product-top speakable-hero">
      <div className="fh-mk-wrap">
        <Hero
          className="fh-product-hero"
          title={headline}
          lead={<span className="speakable-description">{sub}</span>}
          actions={
            <>
              <PrimaryLink cta={primaryCTA} />
              {/* Its 24px line height keeps the link a 24px target. */}
              <Link
                to={secondaryCTA.href}
                className="fh-mk-quiet-link fh-hover-group fh-subhead fh-soft"
              >
                {secondaryCTA.label}{" "}
                <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine fh-mk-arrow" />
              </Link>
            </>
          }
          aside={picture}
        >
          <p className="fh-small fh-quiet">{pricing}</p>
        </Hero>
      </div>
    </div>
  );
}

export function HowItWorks({ steps }: { steps: { title: string; body: React.ReactNode }[] }) {
  return (
    <section className="fh-product-band-2">
      <div className="fh-mk-wrap">
        <SectionHeading>How It Works</SectionHeading>
        <ol className="fh-home-how-steps fh-product-steps">
          {steps.map((step) => (
            <li key={step.title}>
              <div className="fh-mb-2 fh-body fh-medium fh-text">{step.title}</div>
              <p className="fh-home-text-3 fh-copy fh-soft">{step.body}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

interface ProductFeatureBlock {
  title: string;
  body: React.ReactNode;
  ui: React.ReactNode;
  /** A tall UI (a table): a window that scrolls, named here. */
  tallLabel?: string;
}

export function FeatureBlocks({ blocks }: { blocks: ProductFeatureBlock[] }) {
  return (
    <section className="fh-product-band speakable-features">
      <div className="fh-mk-wrap">
        <Features>
          {blocks.map((block) => (
            <FeatureBlock
              key={block.title}
              title={block.title}
              body={block.body}
              media={block.ui}
              scrollLabel={block.tallLabel}
              headingLevel="h2"
              alignStart
            />
          ))}
        </Features>
      </div>
    </section>
  );
}

/** The price beside what it includes. */
function ProductPricing({
  price,
  priceLabel,
  points,
  included,
  cta,
}: {
  price: string;
  priceLabel: string;
  points: string[];
  included: string[];
  cta: CTA;
}) {
  return (
    <section className="fh-product-band-3">
      <div className="fh-mk-wrap">
        <SectionHeading>Pricing</SectionHeading>
        <div className="fh-product-price">
          <PriceGrid>
            <PriceCard
              price={price}
              label={priceLabel}
              points={points}
              action={<PrimaryLink cta={cta} />}
            />
          </PriceGrid>
          <div>
            <h3 className="fh-mb-4 fh-body fh-medium fh-text">Included</h3>
            <ul role="list" className="fh-product-included fh-copy fh-soft">
              {included.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

/** The per-product FAQ: one question open at a time. Capsomer's disclosure is a native details element, so sections sharing a name open one at a time with no script, and every answer is in the HTML (conventions-web.md 6). */
export function ProductFAQ({ name, faqs }: { name: string; faqs: FaqItem[] }) {
  return (
    <section className="fh-product-band-2">
      <div className="fh-mk-wrap">
        <Questions name={name} items={faqs} />
      </div>
    </section>
  );
}

type Spoke = "recovery" | "disputes" | "intelligence";

/** A whole spoke, in order: the hero beside its picture, How it works, the feature blocks, Pricing, Questions and the closing section, led by `cta`. */
export function ProductPage({
  spoke,
  hero,
  picture,
  steps,
  blocks,
  pricing,
  faqs,
  closing,
  cta,
}: {
  spoke: Spoke;
  hero: { headline: string; sub: string; pricing: string };
  /** Drawn beside the hero's words: the app's panel in Stripe, or the product's own screen. */
  picture: React.ReactNode;
  steps: { title: string; body: React.ReactNode }[];
  blocks: ProductFeatureBlock[];
  pricing: { price: string; priceLabel: string; points: string[]; included: string[] };
  faqs: FaqItem[];
  closing: { title: string; sub?: string };
  cta: CTA;
}) {
  return (
    // Capsomer's amber family with Foxhound's neutrals, and the family's focus ring inside the page.
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <ProductHero
        {...hero}
        picture={picture}
        primaryCTA={cta}
        secondaryCTA={{ href: `/docs/${spoke}`, label: "Read the guide" }}
      />
      <HowItWorks steps={steps} />
      <FeatureBlocks blocks={blocks} />
      <ProductPricing {...pricing} cta={cta} />
      <ProductFAQ name={`${spoke}-faq`} faqs={faqs} />
      <Closing
        title={closing.title}
        text={closing.sub ?? ""}
        lead={cta === INSTALL_CTA ? "install" : "audit"}
      />
    </div>
  );
}

/** The free audit, the primary button on every spoke but Disputes. */
export const AUDIT_CTA: CTA = { href: "/audit", label: "Free failed-payment audit" };

/** The Stripe App Marketplace listing, the primary button on Recovery and Disputes: the app installs from there. */
export const INSTALL_CTA: CTA = { href: STRIPE_APP_LISTING_URL, label: "Install from Stripe" };
