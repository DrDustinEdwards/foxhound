import { useState, type FormEvent } from "react";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { Pill } from "capsomer/react/status";
import "capsomer/status.css";
import { Link } from "capsomer/react/link";
import "capsomer/panel.css";
import "capsomer/field.css";

import { BADGE_PILL } from "~/lib/recovery/labels";
import { CARD_SM } from "~/components/marketing-card";
import { Arrow } from "~/components/home-parts";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { ToolReading } from "~/components/tools/tool-parts";
import {
  CATEGORY_LABEL,
  CATEGORY_ORDER,
  DECLINE_CODES,
  DECLINE_CODES_PATH,
  declineCodePath,
  listDeclineCodeViews,
} from "~/lib/decline-codes/codes";
import { CATEGORY_STATUS_LABEL, categoryBadgeTone } from "~/lib/decline-codes/presentation";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { pageMeta } from "~/lib/seo/meta";
import { TOOL_READING } from "~/lib/tools/catalog";
import {
  declineQueryMatches,
  declineSearchHaystack,
  declineSearchStatus,
  exactDeclineCode,
} from "~/lib/tools/decline-search";

import type { Route } from "./+types/index";
import "~/reference.css";
import "~/site-header.css";
import { DeclineMark } from "~/components/decline-mark";

// The decline-code reference library hub. Cards are grouped by classification category in CATEGORY_ORDER, because the category is what decides recovery behavior (app/lib/recovery/decline.ts).

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(loaderData, {
    title: "Stripe Decline Code Library",
    description:
      "Search Stripe decline codes in this library by the API name or a phrase. Underscores and hyphens both match. This is not Stripe's full list.",
    path: DECLINE_CODES_PATH,
    pageType: "CollectionPage",
  });
}

export const loader = siteUrlLoader;

export default function DeclineCodesIndex() {
  const views = listDeclineCodeViews();
  const [query, setQuery] = useState("");
  const haystack = (code: (typeof views)[number]) =>
    declineSearchHaystack({
      code: code.code,
      displayName: code.displayName,
      category: CATEGORY_LABEL[code.category],
    });
  const visible = views.filter((code) => declineQueryMatches(haystack(code), query));
  const byCategory = CATEGORY_ORDER.map((category) => ({
    category,
    codes: views.filter((v) => v.category === category),
  })).filter((g) => g.codes.length > 0);

  function jump(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const typed = String(new FormData(event.currentTarget).get("q") ?? "");
    const exact = exactDeclineCode(
      typed,
      DECLINE_CODES.map((code) => code.code),
    );
    const matches = views.filter((code) => declineQueryMatches(haystack(code), typed));
    const only = matches.length === 1 ? matches[0] : undefined;
    const code = exact ?? (typed.trim() && only ? only.code : null);
    if (code) window.location.assign(declineCodePath(code));
  }

  return (
    <div>
      <MarketingPageHeader
        title="Stripe decline code library"
        subtext="Search by the Stripe code or a phrase. Underscores and hyphens both match. Foxhound uses each code's category to decide whether it retries or emails."
      />

      {/* Capsomer's amber family with Foxhound's own neutrals (.fh-cap, as /blog):
          the cards' accent edge and the focus ring read the family. */}
      <div
        className="fh-mk-body fh-mk-body-wide fh-cap"
        data-cap-site="foxhound"
        data-family="amber"
        data-island="decline-search"
      >
        <form role="search" className="fh-mb-6" onSubmit={jump}>
          <div className="cap-field">
            <label className="cap-field-label" htmlFor="decline-search">
              Search codes
            </label>
            <input
              id="decline-search"
              className="cap-input"
              type="search"
              name="q"
              placeholder="insufficient_funds or expired card"
              autoComplete="off"
              onInput={(event) => setQuery(event.currentTarget.value)}
            />
            <p className="cap-field-help">
              The API uses underscores. These page addresses use hyphens. Either form finds the
              code.
            </p>
          </div>
        </form>
        <p className="fh-mb-4 fh-small fh-soft" role="status" data-search-status>
          {declineSearchStatus(query, visible.length, views.length)}
        </p>
        <p className="fh-mb-6 fh-body fh-soft" data-search-empty hidden={visible.length > 0}>
          No decline code matches that.
        </p>
        {byCategory.map((group) => {
          const shown = group.codes.filter((code) => declineQueryMatches(haystack(code), query));
          return (
            <section
              key={group.category}
              className="fh-codes-band"
              data-code-group
              hidden={shown.length === 0}
            >
              <div className="fh-codes-row">
                <h2 className="fh-title fh-medium fh-text">
                  <DeclineMark category={group.category}>
                    {CATEGORY_LABEL[group.category]}
                  </DeclineMark>
                </h2>
                <Pill {...BADGE_PILL[categoryBadgeTone(group.category)]}>
                  {CATEGORY_STATUS_LABEL[group.category]}
                </Pill>
              </div>
              <div className="fh-mk-cards-3">
                {group.codes.map((code) => (
                  <Link
                    key={code.code}
                    to={declineCodePath(code.code)}
                    className={CARD_SM}
                    data-search={haystack(code)}
                    data-code={code.code}
                    hidden={!declineQueryMatches(haystack(code), query)}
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
          );
        })}
        <ToolReading links={TOOL_READING[DECLINE_CODES_PATH] ?? []} />
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
