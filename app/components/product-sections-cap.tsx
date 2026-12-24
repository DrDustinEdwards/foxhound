import "~/flat-status.css";
import { FeatureBlock, Features } from "capsomer/react/feature";
import { Icon, iconArrowRight } from "capsomer/react/icons";
import { ProcessSteps } from "capsomer/react/process";
import { CtaBand } from "capsomer/react/cta-band";
import { Hero } from "capsomer/react/hero";
import { Link, ButtonLink } from "capsomer/react/link";
import { appLinkRel } from "~/lib/marketing/app-links";
import { Faq, type FaqItem } from "capsomer/react/faq";

import "capsomer/disclosure.css";
import "capsomer/faq.css";
import "capsomer/feature.css";
import "capsomer/cta-band.css";
import "capsomer/hero.css";
import "capsomer/panel.css";
import "capsomer/process.css";
import "capsomer/button.css";
// Capsomer's tokens and the amber family (capbase layer), which every part below reads. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

// The /product spoke page built from Capsomer's parts: six sections in one 1100px column, each flush left under a heavy rule. All four spokes render ProductPage. Card padding and button heights are set through Capsomer's own variables (--pad-card, --cap-btn-h), not by CSS laid over its parts.

interface CTA {
  href: string;
  label: string;
}

/** A Capsomer primary button that is a link, at the large size. */
function PrimaryLink({ cta }: { cta: CTA }) {
  return (
    <ButtonLink
      to={cta.href}
      rel={appLinkRel(cta.href)}
      className="fh-mk-big-button"
      variant="primary"
      size="lg"
    >
      {cta.label}
    </ButtonLink>
  );
}

/** A section's name as its heading, flush left under the section's rule. */
function SectionLabel({ children }: { children: React.ReactNode }) {
  return <h2 className="fh-mb-6 fh-section fh-semibold fh-text">{children}</h2>;
}

function ProductHero({
  headline,
  sub,
  pricing,
  aside,
  primaryCTA,
  secondaryCTA,
}: {
  headline: string;
  sub: string;
  pricing: string;
  aside?: React.ReactNode;
  primaryCTA: CTA;
  secondaryCTA: CTA;
}) {
  return (
    <Hero
      className="speakable-hero fh-product-hero"
      title={headline}
      lead={<span className="speakable-description">{sub}</span>}
      aside={aside}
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
    >
      <p className="fh-mono fh-small fh-quiet">{pricing}</p>
    </Hero>
  );
}

function HowItWorks({ steps }: { steps: { title: string; body: React.ReactNode }[] }) {
  return (
    <section className="fh-mk-band fh-product-steps">
      <div className="fh-mk-wrap fh-mk-ruled fh-mk-split">
        <SectionLabel>How it works</SectionLabel>
        <ProcessSteps steps={steps.map((step) => ({ title: step.title, text: step.body }))} />
      </div>
    </section>
  );
}

interface ProductFeatureBlock {
  title: string;
  body: React.ReactNode;
  ui: React.ReactNode;
}

function FeatureBlocks({
  sectionLabel,
  blocks,
}: {
  sectionLabel: string;
  blocks: ProductFeatureBlock[];
}) {
  return (
    <section className="fh-mk-band fh-product-features fh-preview speakable-features">
      <div className="fh-mk-wrap fh-mk-ruled fh-mk-split">
        <SectionLabel>{sectionLabel}</SectionLabel>
        <Features>
          {blocks.map((block) => (
            <FeatureBlock
              key={block.title}
              title={block.title}
              body={block.body}
              media={block.ui}
              alignStart
            />
          ))}
        </Features>
      </div>
    </section>
  );
}

function ProductPricing({
  price,
  priceLabel,
  points,
  cta,
}: {
  price: string;
  priceLabel: string;
  points: string[];
  cta: CTA;
}) {
  return (
    <section className="fh-mk-band">
      <div className="fh-mk-wrap fh-mk-ruled fh-mk-split">
        <SectionLabel>Pricing</SectionLabel>
        <div className="fh-product-price">
          <div>
            <p className="fh-mono fh-hero fh-medium fh-tight fh-text">{price}</p>
            <p className="fh-mb-6 fh-copy fh-soft">{priceLabel}</p>
            <PrimaryLink cta={cta} />
          </div>
          <ul role="list" className="fh-mk-rows fh-small fh-soft">
            {points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

/** The per-product FAQ: one question open at a time. Capsomer's disclosure is a native details element, so sections sharing a name open one at a time with no script, and every answer is in the HTML (conventions-web.md 6). */
function ProductFAQ({ name, faqs }: { name: string; faqs: FaqItem[] }) {
  return (
    <section className="fh-mk-band">
      <div className="fh-mk-wrap fh-mk-ruled fh-mk-split">
        <SectionLabel>Questions</SectionLabel>
        <Faq variant="accordion" name={name} items={faqs} />
      </div>
    </section>
  );
}

function BottomCTA({ title, sub, cta }: { title: string; sub: string; cta: CTA }) {
  return (
    <CtaBand quiet className="fh-closing-band" title={title} actions={<PrimaryLink cta={cta} />}>
      {sub}
    </CtaBand>
  );
}

type Spoke = "audit" | "recovery" | "disputes" | "intelligence";

/** A whole spoke, in order: the hero, How it works, the feature blocks, Pricing, Questions and the closing block, every button to `cta`. */
export function ProductPage({
  spoke,
  hero,
  steps,
  sectionLabel,
  blocks,
  pricing,
  faqs,
  closing,
  cta,
}: {
  spoke: Spoke;
  /** aside: what stands beside the hero's words, a sample receipt on Recovery and Disputes. */
  hero: { headline: string; sub: string; pricing: string; aside?: React.ReactNode };
  steps: { title: string; body: React.ReactNode }[];
  sectionLabel: string;
  blocks: ProductFeatureBlock[];
  pricing: { price: string; priceLabel: string; points: string[] };
  faqs: FaqItem[];
  closing: { title: string; sub: string };
  cta: CTA;
}) {
  return (
    // Capsomer's amber family with Foxhound's neutrals, and the family's focus ring inside the page.
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <ProductHero
        {...hero}
        primaryCTA={cta}
        secondaryCTA={{ href: `/docs/${spoke}`, label: "Read the guide" }}
      />
      <HowItWorks steps={steps} />
      <FeatureBlocks sectionLabel={sectionLabel} blocks={blocks} />
      <ProductPricing {...pricing} cta={cta} />
      <ProductFAQ name={`${spoke}-faq`} faqs={faqs} />
      <BottomCTA {...closing} cta={cta} />
    </div>
  );
}

/** The free audit, the primary button on every spoke but Disputes. */
export const AUDIT_CTA: CTA = { href: "/audit", label: "Run your free audit" };
