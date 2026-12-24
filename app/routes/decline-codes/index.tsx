import { useState, type FormEvent } from "react";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import "capsomer/status.css";
import { Link } from "capsomer/react/link";
import "capsomer/panel.css";
import "capsomer/field.css";

import { MarketingPageHeader } from "~/components/marketing-page-header";
import { ToolReading } from "~/components/tools/tool-parts";
import {
  DECLINE_CODES,
  DECLINE_CODES_PATH,
  declineCodePath,
  listDeclineCodeViews,
} from "~/lib/decline-codes/codes";
import { DECLINE_CATEGORIES } from "~/lib/constants";
import { DECLINE_CATEGORY_LABELS } from "~/lib/recovery/labels";
import { CATEGORY_STATUS_LABEL } from "~/lib/decline-codes/presentation";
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

// The decline-code reference library hub. Codes are rows grouped by classification category in DECLINE_CATEGORIES, because the category is what decides recovery behavior (app/lib/recovery/decline.ts).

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
      category: DECLINE_CATEGORY_LABELS[code.category],
    });
  const visible = views.filter((code) => declineQueryMatches(haystack(code), query));
  const byCategory = DECLINE_CATEGORIES.map((category) => ({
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
                    {DECLINE_CATEGORY_LABELS[group.category]}
                  </DeclineMark>
                </h2>
                <span className="fh-small fh-quiet">{CATEGORY_STATUS_LABEL[group.category]}</span>
              </div>
              <div className="fh-mk-rows">
                {group.codes.map((code) => (
                  <Link
                    key={code.code}
                    to={declineCodePath(code.code)}
                    className="fh-codes-item"
                    data-search={haystack(code)}
                    data-code={code.code}
                    hidden={!declineQueryMatches(haystack(code), query)}
                  >
                    <span className="fh-medium fh-text">{code.displayName}</span>
                    <span className="fh-mono fh-small fh-quiet">{code.code}</span>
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
