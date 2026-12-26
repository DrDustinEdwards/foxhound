import { FeatureBlock, Features } from "capsomer/react/feature";
import { Icon, iconArrowRight } from "capsomer/react/icons";
import { PriceCard, PriceGrid } from "capsomer/react/price-card";
import { CtaBand } from "capsomer/react/cta-band";
import { Hero } from "capsomer/react/hero";
import { Link, ButtonLink } from "capsomer/react/link";
import { appLinkRel } from "~/lib/marketing/app-links";
import { Faq, type FaqItem } from "capsomer/react/faq";
import { H2 } from "~/components/home-parts";
import { STRIPE_APP_LISTING_URL } from "~/lib/constants";

import "capsomer/disclosure.css";
import "capsomer/faq.css";
import "capsomer/feature.css";
import "capsomer/cta-band.css";
import "capsomer/hero.css";
import "capsomer/panel.css";
import "capsomer/price-card.css";
import "capsomer/button.css";
// Capsomer's tokens and the amber family (capbase layer), which every part below reads. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

// The /product spoke page built from Capsomer's parts: six sections in the 1100px column, headings set as the home page sets them. All four spokes render ProductPage. Card padding and button heights are set through Capsomer's own variables (--pad-card, --cap-btn-h), not by CSS laid over its parts.

interface CTA {
  href: string;
  label: string;
}

/** A Capsomer primary button that is a link, at the large size. */
function PrimaryLink({ cta }: { cta: CTA }) {
  const look = { className: "fh-mk-big-button", variant: "primary", size: "lg" } as const;
  // The Stripe App Marketplace listing is another site.
  return cta.href.startsWith("https://") ? (
    <ButtonLink href={cta.href} away {...look}>
      {cta.label}
    </ButtonLink>
  ) : (
    <ButtonLink to={cta.href} rel={appLinkRel(cta.href)} {...look}>
      {cta.label}
    </ButtonLink>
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

function HowItWorks({ steps }: { steps: { title: string; body: React.ReactNode }[] }) {
  return (
    <section className="fh-product-band-2">
      <div className="fh-mk-wrap">
        <SectionHeading>How it works</SectionHeading>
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
  /** The middle block: the whole block on a lifted surface. */
  lifted?: boolean;
  /** A tall UI (a table): a window that scrolls, named here. */
  tallLabel?: string;
}

function FeatureBlocks({ blocks }: { blocks: ProductFeatureBlock[] }) {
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
              lifted={block.lifted}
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
function ProductFAQ({ name, faqs }: { name: string; faqs: FaqItem[] }) {
  return (
    <section className="fh-product-band-2">
      <div className="fh-mk-wrap">
        <SectionHeading>Questions</SectionHeading>
        <div className="fh-product-wrap-4">
          <Faq variant="cards" name={name} items={faqs} />
        </div>
      </div>
    </section>
  );
}

function BottomCTA({ title, sub, cta }: { title: string; sub: string; cta: CTA }) {
  return (
    <CtaBand
      quiet
      className="fh-closing-band fh-closing-product"
      title={title}
      actions={<PrimaryLink cta={cta} />}
    >
      {sub}
    </CtaBand>
  );
}

type Spoke = "audit" | "recovery" | "disputes" | "intelligence";

/** A whole spoke, in order: the hero beside its picture, How it works, the feature blocks, Pricing, Questions and the closing block, every button to `cta`. */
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
  closing: { title: string; sub: string };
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
      <BottomCTA {...closing} cta={cta} />
    </div>
  );
}

/** The free audit, the primary button on every spoke but Disputes. */
export const AUDIT_CTA: CTA = { href: "/audit", label: "Run your free audit" };

/** The Stripe App Marketplace listing, the primary button on Recovery and Disputes: the app installs from there. */
export const INSTALL_CTA: CTA = { href: STRIPE_APP_LISTING_URL, label: "Install from Stripe" };
