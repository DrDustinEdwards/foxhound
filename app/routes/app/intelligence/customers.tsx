import { Table } from "capsomer/react/table";
import { plural } from "@drdustinedwards/site-helpers/text";
import { Icon, iconScale } from "capsomer/react/icons";
import type { ReactNode } from "react";
import { Form } from "react-router";
import { Link, routerRenderLink } from "capsomer/react/link";
import { FilterBar } from "capsomer/react/filter-bar";
import { Empty } from "capsomer/react/empty";
import { Pagination, pageHref, parsePage } from "capsomer/react/pagination";
import "capsomer/button.css";
import "capsomer/empty.css";
import "capsomer/field.css";
import "capsomer/filter-bar.css";
import "capsomer/panel.css";
import "capsomer/pagination.css";
import "capsomer/select.css";
import "capsomer/status.css";
import "capsomer/table.css";
// Capsomer's tokens, imported so the page is whole under any layout.
import "~/site-header.css";

import { accountScope } from "~/lib/auth/context";
import { DEMO_BUSINESSES } from "~/lib/demo/constants";
import {
  capitalizeTier,
  formatRelativeLastSeen,
  hasDisputeHistorySignal,
  planTierPill,
  scheduledChangeLabel,
} from "~/lib/intelligence/customer-directory";
import {
  customersWithActiveRecovery,
  listCustomerDirectory,
  listCustomerTiers,
  type CustomerDirectorySort,
} from "~/lib/intelligence/directory.server";
import type { HealthScoreBand } from "~/lib/intelligence/health-band";
import { HealthCell, MrrCell } from "~/components/intelligence-cells";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import { chipLabelFor } from "~/lib/intelligence/recommendation-display";

import { ConsolePage } from "~/components/console-page";
import type { Route } from "./+types/customers";
import { noindexMeta } from "~/lib/seo/noindex";

// /intelligence/customers. No Foxhound class sits on a Capsomer element: page classes go on elements of its own around or inside the part. The filter bar is an approved addition.

export const meta = noindexMeta("Customers - Foxhound");

const HEALTH_BANDS: HealthScoreBand[] = ["healthy", "watch", "at_risk"];
const HEALTH_BAND_LABEL: Record<HealthScoreBand, string> = {
  healthy: "Healthy",
  watch: "Watch",
  at_risk: "At risk",
};

function parseHealthBand(value: string | null): HealthScoreBand | null {
  return value != null && (HEALTH_BANDS as string[]).includes(value)
    ? (value as HealthScoreBand)
    : null;
}

export async function loader({ context, request }: Route.LoaderArgs) {
  const { auth, db, accountId } = accountScope(context);

  const params = new URL(request.url).searchParams;
  const search = params.get("q")?.trim() || null;
  const tier = params.get("tier") || null;
  const healthBand = parseHealthBand(params.get("band"));
  const sort: CustomerDirectorySort = params.get("sort") === "mrr_desc" ? "mrr_desc" : "health_asc";
  const page = parsePage(params.get("page"));

  const nowMs = Date.now();
  const [result, tiers] = await Promise.all([
    listCustomerDirectory(db, accountId, { search, tier, healthBand, sort, page }),
    listCustomerTiers(db, accountId),
  ]);
  const recovering = await customersWithActiveRecovery(
    db,
    accountId,
    result.customers.map((c) => c.stripeCustomerId),
  );

  return {
    // Only what the page shows reaches the browser: no email, and the two signals as booleans, not their JSON. The query's other caller (the MCP tool) keeps both and masks them.
    result: {
      ...result,
      customers: result.customers.map((c) => ({
        stripeCustomerId: c.stripeCustomerId,
        customerName: c.customerName,
        currentPlanTier: c.currentPlanTier,
        mrrContributionCents: c.mrrContributionCents,
        currency: c.currency,
        healthScore: c.healthScore,
        lastSeenAt: c.lastSeenAt,
        hasActiveRecovery: recovering.has(c.stripeCustomerId),
        hasDisputeHistory: hasDisputeHistorySignal(c.disputeSignals),
        chip: chipLabelFor(c.recommendedAction),
        scheduled: scheduledChangeLabel(
          c.scheduledChangeKind,
          c.scheduledChangeAt,
          new Date(nowMs),
        ),
      })),
    },
    tiers,
    filters: { search: search ?? "", tier: tier ?? "", healthBand: healthBand ?? "", sort },
    // Already resolved per request, so the H1 costs no query.
    accountName: auth.membership.accountName,
    // The other demo business, for the footer pointing at the switcher.
    otherDemoName: auth.isDemo
      ? (DEMO_BUSINESSES.find((b) => b.accountId !== accountId)?.name ?? null)
      : null,
    nowMs,
  };
}

/** Defaults left out; paging never drops a filter. */
function customersHref(filters: Filters, page: number): string {
  return pageHref(
    "/intelligence/customers",
    {
      q: filters.search,
      tier: filters.tier,
      band: filters.healthBand,
      sort: filters.sort === "health_asc" ? null : filters.sort,
    },
    page,
  );
}

type Filters = { search: string; tier: string; healthBand: string; sort: CustomerDirectorySort };

/** An empty list then means "nothing matched", not "nothing yet". The sort narrows nothing. */
function isFiltered(filters: Filters): boolean {
  return Boolean(filters.search || filters.tier || filters.healthBand);
}

export default function IntelligenceCustomersPage({ loaderData }: Route.ComponentProps) {
  const { result, tiers, filters, accountName, otherDemoName, nowMs } = loaderData;
  const now = new Date(nowMs);
  const filtered = isFiltered(filters);
  // The empty card replaces the table only when the account has no customers at all; under a filter the bar stays.
  const noData = result.totalCount === 0 && !filtered;

  const heading = accountName ? `${accountName} Customers` : "Customers";

  return (
    <ConsolePage
      title={heading}
      lead={
        result.totalCount > 0 ? (
          <p className="fh-customers-count fh-mono fh-small fh-quiet">
            {plural(result.totalCount, "customer")} ·{" "}
            {formatMoney(result.totalMrrCents, result.currency)}/mo total MRR
          </p>
        ) : null
      }
    >
      {noData ? (
        <Empty kind="nothing-yet" titleAs="h2" title="No Customer Data Yet" />
      ) : (
        <>
          <div className="fh-mb-6">
            <CustomerFilters filters={filters} tiers={tiers} />
          </div>

          {result.customers.length === 0 ? (
            <Empty kind="no-match" title="No customers match these filters." />
          ) : (
            <div className="cap-panel">
              <div className="cap-panel-body" data-flush="">
                <Table caption="Customers" captionHidden reflow="medium">
                  <thead>
                    <tr>
                      <th scope="col">Customer</th>
                      <th scope="col">Plan</th>
                      <th scope="col" data-num="">
                        MRR
                      </th>
                      <th scope="col" data-num="">
                        Health
                      </th>
                      <th scope="col">Last seen</th>
                      <th scope="col">Signals</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.customers.map((c) => {
                      const pill = planTierPill(c.currentPlanTier);
                      return (
                        <tr key={c.stripeCustomerId}>
                          <th scope="row">
                            <Link
                              className="fh-customers-name fh-semibold fh-text"
                              to={`/intelligence/customers/${c.stripeCustomerId}`}
                            >
                              {c.customerName ?? "(unnamed)"}
                            </Link>
                            {c.chip ? (
                              <span className="fh-ml-3 fh-mono fh-tiny fh-regular fh-quiet">
                                {c.chip}
                              </span>
                            ) : null}
                            <span className="fh-line fh-mono fh-tiny fh-quiet">
                              {c.stripeCustomerId}
                            </span>
                            {/* From the Stripe subscription schedule or cancel_at. */}
                            {c.scheduled ? (
                              <span className="fh-line fh-tiny fh-regular fh-soft">
                                {c.scheduled}
                              </span>
                            ) : null}
                          </th>
                          <td data-label="Plan">
                            {/* Pill markup, not Pill, which adds a status glyph; a plan is not a status. */}
                            <span className="cap-pill" data-tone={pill.tone} data-variant="outline">
                              {pill.label}
                            </span>
                          </td>
                          <MrrCell cents={c.mrrContributionCents} currency={c.currency} />
                          <HealthCell score={c.healthScore} />
                          <td data-label="Last seen">
                            <span className="fh-mono fh-quiet">
                              {formatRelativeLastSeen(c.lastSeenAt, now)}
                            </span>
                          </td>
                          <td data-label="Signals">
                            <div className="fh-customers-flag">
                              {c.hasActiveRecovery ? (
                                <span
                                  role="img"
                                  className="fh-customers-dot"
                                  title="Active recovery"
                                  aria-label="Active recovery"
                                />
                              ) : null}
                              {c.hasDisputeHistory ? (
                                <span
                                  className="fh-customers-scale fh-quiet"
                                  title="Dispute history"
                                >
                                  <Icon
                                    d={iconScale}
                                    className="fh-icon-14"
                                    label="Dispute history"
                                  />
                                </span>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </Table>
              </div>
            </div>
          )}
        </>
      )}

      {result.totalPages > 1 ? (
        <div className="fh-mt-5">
          <Pagination
            form="steps"
            page={result.page}
            pageCount={result.totalPages}
            hrefFor={(n) => customersHref(filters, n)}
            renderLink={routerRenderLink}
            label="Customer pages"
          />
        </div>
      ) : null}

      {otherDemoName ? (
        <p className="fh-customers-foot fh-center fh-caption fh-quiet">
          Switch accounts in the top nav to see {otherDemoName} customers.
        </p>
      ) : null}
    </ConsolePage>
  );
}

/** A GET form, so it works with no script. */
function CustomerFilters({ filters, tiers }: { filters: Filters; tiers: string[] }) {
  return (
    <div className="cap-panel">
      <div className="cap-panel-body">
        {/* The label size goes on a wrapper: Capsomer's field label sets none, and its base.css is not loaded. */}
        <div className="fh-small">
          <FilterBar
            label="Filter customers"
            Form={Form}
            className="fh-filter-panel"
            applyVariant="primary"
            applyLabel="Filter"
          >
            <div className="cap-field">
              <label className="cap-field-label" htmlFor="customers-q">
                Name or email
              </label>
              <input
                className="cap-input"
                id="customers-q"
                type="text"
                name="q"
                defaultValue={filters.search}
                placeholder="Search"
              />
            </div>
            <FilterSelect id="tier" label="Plan" defaultValue={filters.tier}>
              <option value="">All plans</option>
              {tiers.map((t) => (
                <option key={t} value={t}>
                  {capitalizeTier(t)}
                </option>
              ))}
            </FilterSelect>
            <FilterSelect id="band" label="Health" defaultValue={filters.healthBand}>
              <option value="">All health bands</option>
              {HEALTH_BANDS.map((b) => (
                <option key={b} value={b}>
                  {HEALTH_BAND_LABEL[b]}
                </option>
              ))}
            </FilterSelect>
            <FilterSelect id="sort" label="Sort" defaultValue={filters.sort}>
              <option value="health_asc">Health, lowest first</option>
              <option value="mrr_desc">MRR, highest first</option>
            </FilterSelect>
          </FilterBar>
        </div>
      </div>
    </div>
  );
}

/** Its name is the query parameter it filters on. */

function FilterSelect({
  id,
  label,
  defaultValue,
  children,
}: {
  id: string;
  label: string;
  defaultValue: string;
  children: ReactNode;
}) {
  return (
    <div className="cap-field">
      <label className="cap-field-label" htmlFor={`customers-${id}`}>
        {label}
      </label>
      <div className="cap-select-wrap">
        <select className="cap-select" id={`customers-${id}`} name={id} defaultValue={defaultValue}>
          {children}
        </select>
      </div>
    </div>
  );
}
