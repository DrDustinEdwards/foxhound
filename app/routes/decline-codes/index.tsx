import { useState } from "react";
import { useNavigate } from "react-router";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { Button } from "capsomer/react/button";
import { Field } from "capsomer/react/field";
import { Pill } from "capsomer/react/status";
import "capsomer/status.css";
import "capsomer/button.css";
import "capsomer/field.css";
import { Link } from "capsomer/react/link";
import "capsomer/panel.css";

import { BADGE_PILL } from "~/lib/recovery/labels";
import { CARD_SM } from "~/components/marketing-card";
import { Arrow } from "~/components/home-parts";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import {
  CATEGORY_LABEL,
  CATEGORY_ORDER,
  DECLINE_CODES_PATH,
  declineCodePath,
  listDeclineCodeViews,
} from "~/lib/decline-codes/codes";
import { CATEGORY_STATUS_LABEL, categoryBadgeTone } from "~/lib/decline-codes/presentation";
import { declineJumpHref, matchingDeclineItems } from "~/lib/marketing/tools/decline-search";
import { siteUrl } from "~/lib/seo/jsonld";
import { pageMeta } from "~/lib/seo/meta";

import type { Route } from "./+types/index";
import "~/reference.css";

// The decline-code reference library hub. Cards are grouped by classification category in CATEGORY_ORDER, because the category is what decides recovery behavior (app/lib/recovery/decline.ts). The search box filters those cards in the browser. A query with no script still works: the form reloads this page and the same filter runs on the server.

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(loaderData, {
    title: "Stripe Decline Code Library",
    description:
      "What every major Stripe decline code means, why it happens, and how to recover it, grouped by soft, network, expired, fraud, revoked and unclassified.",
    path: DECLINE_CODES_PATH,
    pageType: "CollectionPage",
  });
}

export function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const q = (new URL(request.url).searchParams.get("q") ?? "").slice(0, 80);
  return { siteUrl: siteUrl(env), q };
}

export default function DeclineCodesIndex({ loaderData }: Route.ComponentProps) {
  const navigate = useNavigate();
  const [query, setQuery] = useState(loaderData.q);
  const views = listDeclineCodeViews();
  const items = views.map((view) => ({
    code: view.code,
    displayName: view.displayName,
    categoryLabel: CATEGORY_LABEL[view.category],
    href: declineCodePath(view.code),
    category: view.category,
  }));
  const matches = matchingDeclineItems(items, query);
  const matched = new Set(matches.map((item) => item.code));
  const jump = declineJumpHref(matches, query);
  const byCategory = CATEGORY_ORDER.map((category) => ({
    category,
    codes: items.filter((item) => item.category === category),
  })).filter((group) => group.codes.length > 0);
  const searching = query.trim().length > 0;

  return (
    <div>
      <MarketingPageHeader title="Stripe decline code library" />

      {/* Capsomer's amber family with Foxhound's own neutrals (.fh-cap, as /blog):
          the cards' accent edge and the focus ring read the family. */}
      <div
        className="fh-mk-body fh-mk-body-wide fh-cap"
        data-cap-site="foxhound"
        data-family="amber"
        data-island="decline-search"
      >
        <form
          className="fh-mb-6"
          role="search"
          method="get"
          action={DECLINE_CODES_PATH}
          onSubmit={(event) => {
            event.preventDefault();
            if (jump) void navigate(jump);
          }}
        >
          <Field
            label="Find a decline code"
            id="decline-search"
            help="Underscores and hyphens both match, so insufficient_funds and insufficient-funds open the same page."
            action={<Button type="submit">Search</Button>}
          >
            {(props) => (
              <input
                {...props}
                className="cap-input"
                type="search"
                name="q"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                autoComplete="off"
                maxLength={80}
                placeholder="insufficient_funds or insufficient funds"
              />
            )}
          </Field>
        </form>

        <p data-search-count role="status" className="fh-mb-4 fh-small fh-quiet">
          {searching ? `Showing ${matches.length} of ${views.length} codes` : ""}
        </p>
        <p data-search-jump className="fh-mb-4 fh-small fh-soft" hidden={jump == null}>
          {jump ? "Press Enter to open it." : ""}
        </p>
        <p data-search-empty className="fh-body fh-soft" hidden={!searching || matches.length > 0}>
          No decline code matches that search. Try the code with underscores or hyphens, or a word
          from its name.
        </p>

        {byCategory.map((group) => (
          <section
            key={group.category}
            className="fh-codes-band"
            data-code-group=""
            hidden={group.codes.every((code) => !matched.has(code.code))}
          >
            <div className="fh-codes-row">
              <h2 className="fh-title fh-medium fh-text">{CATEGORY_LABEL[group.category]}</h2>
              <Pill {...BADGE_PILL[categoryBadgeTone(group.category)]}>
                {CATEGORY_STATUS_LABEL[group.category]}
              </Pill>
            </div>
            <div className="fh-mk-cards-3">
              {group.codes.map((code) => (
                <Link
                  key={code.code}
                  to={code.href}
                  className={`${CARD_SM}`}
                  data-code={code.code}
                  data-name={code.displayName}
                  data-category={code.categoryLabel}
                  hidden={!matched.has(code.code)}
                >
                  <div className="cap-panel-body">
                    <div>
                      <div className="fh-codes-block fh-mono fh-small fh-medium fh-text">
                        {code.displayName}
                      </div>
                      <div className="fh-mb-4 fh-mono fh-tiny fh-quiet">{code.code}</div>
                      <div className="fh-small fh-brand">
                        Read more <Arrow />
                      </div>
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
