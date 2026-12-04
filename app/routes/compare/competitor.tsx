import { marketingMeta } from "~/lib/seo/meta";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { Table } from "capsomer/react/table";
import { ButtonLink, Link } from "capsomer/react/link";
import { CARD, CARD_MD } from "~/components/marketing-card";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { DISPUTE_FEE_PERCENT, RECOVERY_FEE_PERCENT } from "~/lib/billing/page";
import { COMPETITORS } from "~/lib/compare/competitors";
import { RECOVERY_MATURITY_DAYS } from "~/lib/constants";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { siteUrl } from "~/lib/seo/jsonld";

import type { Route } from "./+types/competitor";
import "capsomer/table.css";
import "capsomer/button.css";
import "capsomer/panel.css";
import "~/reference.css";

// Templated Foxhound-vs-competitor page for each of the six named competitors. The row-level copy in app/lib/compare/competitors.ts is source-checked: every claim is either grounded in a well-known public fact or explicitly marked omitted.
export function loader({ params, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const competitor = COMPETITORS[params.competitor];
  if (!competitor) {
    throw new Response("Not found", { status: 404 });
  }
  return { siteUrl: siteUrl(env), competitor };
}

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return [{ title: "Compare - Foxhound" }];
  const { competitor, siteUrl: url } = loaderData;
  return [
    ...marketingMeta({
      title: `Foxhound vs ${competitor.name}`,
      description: `How Foxhound compares to ${competitor.name}: pricing model, what each product does, and honest tradeoffs.`,
      path: `/compare/${competitor.slug}`,
      siteUrl: url,
    }),
  ];
}

export default function ComparePage({ loaderData }: Route.ComponentProps) {
  const { competitor } = loaderData;

  return (
    // Capsomer's amber family with Foxhound's own neutrals (.fh-cap, as /blog):
    // the panels, the button and the focus ring read the family.
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader
        trail={[
          { label: "Compare", href: "/compare" },
          { label: `Foxhound vs ${competitor.name}` },
        ]}
        title={`Foxhound vs ${competitor.name}`}
        subtext={competitor.oneLiner}
      />

      <div className="fh-rival-wrap">
        <Table
          caption={`Foxhound vs ${competitor.name}`}
          captionHidden
          reflow
          className="fh-rival-block-2"
        >
          <thead>
            <tr>
              <th scope="col">Dimension</th>
              <th scope="col">Foxhound</th>
              <th scope="col">{competitor.name}</th>
            </tr>
          </thead>
          <tbody>
            {competitor.rows.map((row) => (
              <tr key={row.dimension}>
                <th scope="row" className="fh-rival-th fh-medium fh-text">
                  {row.dimension}
                </th>
                <td data-label="Foxhound" className="fh-rival-th fh-relaxed fh-soft">
                  {row.foxhound}
                </td>
                <td data-label={competitor.name} className="fh-rival-th fh-relaxed fh-soft">
                  {row.competitor}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>

        <section className={`fh-mb-7-5 ${CARD_MD}`}>
          <div className="cap-panel-body">
            <div>
              <h2 className="fh-mb-4 fh-title fh-medium fh-text">Where Foxhound is behind</h2>
              <ul className="fh-rival-list fh-small fh-relaxed fh-soft">
                {competitor.foxhoundCons.map((con) => (
                  <li key={con} className="fh-mk-point">
                    <span aria-hidden="true" className="fh-rival-label" />
                    <span>{con}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {competitor.priceSource ? (
          <p className="fh-rival-text fh-small fh-quiet">
            {competitor.name} pricing:{" "}
            <a href={competitor.priceSource.url} rel="external noopener noreferrer">
              {competitor.priceSource.url}
            </a>
            , read {competitor.priceSource.checked}.
          </p>
        ) : null}

        {competitor.omittedNote ? (
          <p className="fh-mb-7-5 fh-small fh-quiet">{competitor.omittedNote}</p>
        ) : null}

        <section className="fh-mb-7-5">
          <h2 className="fh-mb-4 fh-title fh-medium fh-text">Other comparisons</h2>
          <ul className="fh-small fh-relaxed">
            {Object.values(COMPETITORS)
              .filter((other) => other.slug !== competitor.slug)
              .map((other) => (
                <li key={other.slug}>
                  <Link to={`/compare/${other.slug}`}>Foxhound vs {other.name}</Link>
                </li>
              ))}
          </ul>
        </section>

        <div className={`${CARD} fh-center`}>
          <div className="cap-panel-body">
            <div>
              <p className="fh-mb-3 fh-body fh-medium fh-text">See Foxhound's pricing in full</p>
              <p className="fh-mb-5-5 fh-small fh-soft">
                {RECOVERY_FEE_PERCENT}% of Foxhound-attributed recoveries, {DISPUTE_FEE_PERCENT}% of
                won disputes with a cap, and Intelligence free. No fee until a recovery has matured{" "}
                {RECOVERY_MATURITY_DAYS} days.
              </p>
              <ButtonLink to="/pricing" variant="primary">
                View pricing
              </ButtonLink>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
