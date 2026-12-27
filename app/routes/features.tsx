import { pageMeta } from "~/lib/seo/meta";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { useMemo, useState } from "react";
import { AnchorBar } from "capsomer/react/anchor-bar";
import { FeatureGrid } from "capsomer/react/feature";

import { HealthScoreBadge } from "~/components/docs/health-score-badge";
import { SequenceSteps } from "~/components/recovery-previews";
import { FeatureFilter } from "~/components/feature-filter";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { Closing, H2 } from "~/components/home-parts";
import { ProductTag } from "~/components/tone-pills";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { FEATURE_FILTER_CSS } from "~/lib/http/inline-styles";
import {
  FEATURES_META_DESCRIPTION,
  publicSections,
  healthBandExampleScores,
  healthBandSentence,
  type FeatureFilterValue,
} from "~/lib/marketing/features-content";
import { readFeatureFacts } from "~/lib/marketing/features-facts.server";
import { siteUrl } from "~/lib/seo/jsonld";

import "capsomer/anchor-bar.css";
import "capsomer/feature-grid.css";
import "capsomer/panel.css";
import "capsomer/chips.css";
import "capsomer/status.css";
import "capsomer/button.css";
// Capsomer's tokens and the amber family, imported so the page is whole under any layout.
import "~/site-header.css";

import type { Route } from "./+types/features";
import "~/features.css";

// /features. Content is lib/marketing/features-content.ts: only shipped capabilities, every number read from the engine.

// Keyed by section id. The sentence and badges read the same band constants.
function SectionInlineExample({ id }: { id: string }) {
  if (id === "automation") {
    return (
      <div className="fh-my-5">
        <SequenceSteps category="soft" />
      </div>
    );
  }
  if (id === "intelligence") {
    return (
      <div className="fh-features-row fh-small fh-soft">
        {healthBandExampleScores().map((score) => (
          <HealthScoreBadge key={score} score={score} />
        ))}
        <span>{healthBandSentence()}</span>
      </div>
    );
  }
  return null;
}

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(loaderData, {
    title: "Features for Stripe Payment Recovery",
    description: FEATURES_META_DESCRIPTION,
    path: "/features",
  });
}

export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  return { siteUrl: siteUrl(env), facts: await readFeatureFacts() };
}

/** For the filter's screen reader line. */
function productCounts(features: { product: string }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const f of features) counts[f.product] = (counts[f.product] ?? 0) + 1;
  return counts;
}

export default function FeaturesPage({ loaderData }: Route.ComponentProps) {
  const { facts } = loaderData;
  const sections = useMemo(() => publicSections(facts), [facts]);
  const [filter, setFilter] = useState<FeatureFilterValue>("All");
  const all = sections.flatMap((s) => s.features);
  const shown = filter === "All" ? all.length : all.filter((f) => f.product === filter).length;

  return (
    <div className="fh-cap fh-features" data-cap-site="foxhound" data-family="amber">
      <style>{FEATURE_FILTER_CSS}</style>
      <MarketingPageHeader title="Features" />

      <div className="fh-mk-body fh-mk-body-wide">
        <div
          data-feature-filter={filter}
          // For a page that does not hydrate (islands/feature-filter.ts).
          data-island="feature-filter"
          data-props={JSON.stringify({ total: all.length, counts: productCounts(all) })}
        >
          <FeatureFilter
            active={filter}
            onChange={setFilter}
            shownCount={shown}
            totalCount={all.length}
          />

          <div className="fh-features-grid">
            <aside className="fh-features-aside">
              <AnchorBar
                always
                orientation="vertical"
                label="Sections"
                sections={sections.map((s) => ({ id: s.id, label: s.label }))}
              />
            </aside>

            {/* The layout renders the one main landmark. */}
            <div className="fh-features-block-4">
              {sections.map((s) => (
                <section key={s.id} id={s.id} className="fh-features-band">
                  <h2 className={`fh-mb-6 ${H2}`}>{s.title}</h2>
                  <SectionInlineExample id={s.id} />
                  {/* FEATURE_FILTER_CSS hides cards by data-product. */}
                  <FeatureGrid
                    items={s.features.map((f) => ({
                      id: f.name,
                      title: f.name,
                      text: f.description,
                      tag: <ProductTag product={f.product} />,
                      attributes: { "data-product": f.product },
                    }))}
                  />
                </section>
              ))}
            </div>
          </div>
        </div>
      </div>
      <Closing />
    </div>
  );
}

export const headers = () => publicPageHeaders();
