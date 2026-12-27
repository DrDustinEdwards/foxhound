import { Icon, iconArrowRight } from "capsomer/react/icons";
import { Table } from "capsomer/react/table";
import { plural } from "@drdustinedwards/site-helpers/text";
import { formatDate } from "capsomer/behavior/time";
import { useCallback, useMemo } from "react";
import { Link, routerRenderLink } from "capsomer/react/link";
import { Breadcrumb } from "capsomer/react/breadcrumb";
import { type ChartFit, ChartFrame } from "capsomer/react/chart-frame";
import { Panel } from "capsomer/react/panel";
import "capsomer/breadcrumb.css";
import "capsomer/panel.css";
import "capsomer/status.css";
// Capsomer's tokens, imported so the page is whole under any layout.
import "~/site-header.css";

import "~/components/charts.css";
import { accountScope } from "~/lib/auth/context";
import { planTierPill, scheduledChangeLabel } from "~/lib/intelligence/customer-directory";
import {
  disputeSignalFields,
  drawHealthHistory,
  engagementSignalFields,
  recoverySignalFields,
  tenureFromSince,
  type HealthReading,
  type SignalField,
} from "~/lib/intelligence/customer-detail";
import { healthScoreClassName } from "~/lib/intelligence/health-band";
import { getCustomerActivity, getCustomerHealthDetail } from "~/lib/intelligence/views.server";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import { recommendOneCustomer } from "~/lib/intelligence/recommendations.server";
import { RecommendationBanner } from "~/components/recommendation-banner";

import type { Route } from "./+types/customer";
import { noindexMeta } from "~/lib/seo/noindex";
import "capsomer/table.css";

// /intelligence/customers/:id. Nothing in Foxhound computes LTV, so the page says so. No raw data toggle: it would print raw database values. The factors list and predictions table are Foxhound's own, held for Dustin, after the other sections.

export const meta = noindexMeta("Customer Health - Foxhound");

// Every query here pins BOTH accountId and stripeCustomerId, so another account's customer is a 404, never a cross-tenant read.
export async function loader({ context, params }: Route.LoaderArgs) {
  const { auth, db, accountId } = accountScope(context);

  const nowMs = Date.now();
  const [detail, activity] = await Promise.all([
    getCustomerHealthDetail(db, accountId, params.id),
    getCustomerActivity(db, accountId, params.id, nowMs),
  ]);
  if (!detail) throw new Response("Not Found", { status: 404 });
  return {
    nowMs,
    accountName: auth.membership.accountName,
    // Only what the page shows reaches the browser.
    customer: {
      stripeCustomerId: detail.stripeCustomerId,
      customerName: detail.customerName,
      customerEmail: detail.customerEmail,
      currentPlanName: detail.currentPlanName,
      currentPlanTier: detail.currentPlanTier,
      mrrContributionCents: detail.mrrContributionCents,
      currency: detail.currency,
      ltvCents: detail.ltvCents,
      scheduled: scheduledChangeLabel(
        detail.scheduledChangeKind,
        detail.scheduledChangeAt,
        new Date(nowMs),
      ),
      customerSince: detail.customerSince,
      healthScore: detail.healthScore,
      healthFactors: detail.healthFactors,
      aiAssessment: detail.aiAssessment,
      aiAssessmentGeneratedAt: detail.aiAssessmentGeneratedAt,
      history: detail.history.map((h) => ({
        recordedAt: h.recordedAt,
        healthScore: h.healthScore,
      })),
      predictions: detail.predictions,
    },
    activity,
    // A read failure leaves the banner out rather than failing the page.
    prediction: await recommendOneCustomer(db, accountId, detail.stripeCustomerId, nowMs).catch(
      () => null,
    ),
  };
}

type Loaded = Route.ComponentProps["loaderData"];

export default function CustomerHealthPage({ loaderData }: Route.ComponentProps) {
  const { customer, activity, accountName, nowMs, prediction } = loaderData;
  const recoveryCount = activity.recovery.failedPaymentCount;
  const hasDisputeHistory = activity.disputes.count > 0;

  // The shell owns the page's one <main>.
  return (
    <div className="fh-customer">
      <div className="fh-mb-5">
        <Breadcrumb
          items={[
            { label: "Customers", href: "/intelligence/customers" },
            { label: customer.customerName ?? customer.stripeCustomerId },
          ]}
          renderLink={routerRenderLink}
        />
      </div>

      <div className="cap-cluster fh-mb-5-5 fh-small" data-gap="5">
        {/* With no account name this reads "All customers". */}
        <Link to="/intelligence/customers" className="fh-customer-id-link fh-mono fh-brand">
          <span aria-hidden="true">←&nbsp;</span>
          {accountName ? `All ${accountName} customers` : "All customers"}
        </Link>
        {recoveryCount > 0 ? (
          <Link to="/recovery/payments" className="fh-customer-stripe-link fh-brand">
            {plural(recoveryCount, "recovery payment")}
            <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine fh-customer-arrow" />
          </Link>
        ) : null}
      </div>

      <div className="fh-intel-stack">
        <HeaderCard customer={customer} lastSeenAt={activity.lastActivityAt} nowMs={nowMs} />

        <RecommendationBanner
          prediction={prediction}
          surface="customer"
          nowMs={nowMs}
          className=""
        />

        <div className="fh-customer-panels">
          <SignalCard
            title="Recovery Signals"
            fields={recoverySignalFields(activity.recovery, customer.currency)}
            empty="No recovery events"
          />
          <SignalCard
            title="Dispute Signals"
            fields={disputeSignalFields(activity.disputes, customer.currency)}
            empty="No dispute history"
          />
          <SignalCard
            title="Engagement Signals"
            fields={engagementSignalFields(activity.engagement)}
            empty="No engagement data yet"
          />
        </div>

        <HealthScoreCard score={customer.healthScore} history={customer.history} />

        {/* Written only for the at-risk customers named in the month's narrative. */}
        {customer.aiAssessment ? (
          <Panel title="Why This Customer Needs Attention">
            <p className="fh-body fh-relaxed fh-text">{customer.aiAssessment}</p>
            {customer.aiAssessmentGeneratedAt ? (
              <p className="fh-mt-4 fh-mono fh-tiny fh-quiet">
                Updated {formatDate(customer.aiAssessmentGeneratedAt, { style: "medium" }) ?? ""}
              </p>
            ) : null}
          </Panel>
        ) : null}
      </div>

      {recoveryCount > 0 || hasDisputeHistory ? (
        <p className="fh-customer-scope fh-center fh-tiny fh-quiet">
          This customer&apos;s data is shared across Recovery, Disputes, and Intelligence.
          {recoveryCount > 0 ? (
            <>
              {" "}
              View their recovery history in{" "}
              <Link to="/recovery/payments" className="fh-customer-link fh-brand">
                Recovery
              </Link>
              .
            </>
          ) : null}
          {hasDisputeHistory ? (
            <>
              {" "}
              View their disputes in{" "}
              <Link to="/disputes/dashboard" className="fh-customer-link fh-brand">
                Disputes
              </Link>
              .
            </>
          ) : null}
        </p>
      ) : null}

      <HeldSections customer={customer} />
    </div>
  );
}

function HeaderCard({
  customer,
  lastSeenAt,
  nowMs,
}: {
  customer: Loaded["customer"];
  lastSeenAt: Date | null;
  nowMs: number;
}) {
  const pill = planTierPill(customer.currentPlanTier);
  const stats: SignalField[] = [
    { label: "Tenure", value: tenureFromSince(customer.customerSince, nowMs) },
    {
      label: "LTV",
      // Nothing computes lifetime value, so say so rather than a dash that reads as zero.
      value:
        customer.ltvCents != null
          ? formatMoney(customer.ltvCents, customer.currency)
          : "Not computed",
    },
    {
      label: "Last seen",
      // The latest event Foxhound has, never customer_context.last_seen_at, which the nightly sync sets to its own run time.
      value: lastSeenAt ? (formatDate(lastSeenAt, { style: "medium" }) ?? "") : "Not tracked",
    },
    {
      label: "Customer since",
      value: customer.customerSince
        ? (formatDate(customer.customerSince, { style: "medium" }) ?? "")
        : "-",
    },
  ];
  return (
    <Panel>
      <div className="fh-customer-top">
        <div className="cap-shrink">
          <h1 className="fh-title fh-semibold fh-text">{customer.customerName ?? "(no name)"}</h1>
          <p className="fh-mt-2 fh-break fh-mono fh-small fh-quiet">
            {customer.customerEmail ?? "-"} ·{" "}
            <span className="fh-quiet">{customer.stripeCustomerId}</span>
          </p>
        </div>
        <div className="fh-customer-score-row">
          {/* Pill markup, not Capsomer's Pill, which adds a status glyph; a plan is not a status. */}
          <span className="cap-pill" data-tone={pill.tone} data-variant="outline">
            {customer.currentPlanName ?? pill.label}
          </span>
          <span className="fh-mono fh-body fh-text">
            {/* Zero shows as "$0/mo"; "-" only when there is no value. */}
            {customer.mrrContributionCents != null
              ? `${formatMoney(customer.mrrContributionCents, customer.currency)}/mo`
              : "-"}
          </span>
        </div>
      </div>
      {/* From the Stripe subscription schedule or cancel_at. */}
      {customer.scheduled ? (
        <p className="fh-mt-4 fh-right fh-small fh-soft">{customer.scheduled}</p>
      ) : null}
      <dl className="fh-customer-stats">
        {stats.map((s) => (
          <div key={s.label}>
            <dt className="fh-tiny fh-quiet fh-caps">{s.label}</dt>
            <dd className="fh-mt-2 fh-mono fh-small fh-text">{s.value}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

function SignalCard({
  title,
  fields,
  empty,
}: {
  title: string;
  fields: SignalField[] | null;
  empty: string;
}) {
  return (
    <Panel title={title} size="sm">
      {fields === null ? (
        <p className="fh-small fh-italic fh-quiet">{empty}</p>
      ) : (
        <dl className="cap-stack fh-small" data-gap="3">
          {fields.map((f) => (
            <div key={f.label} className="fh-customer-fact">
              <dt className="fh-soft">{f.label}</dt>
              <dd className="fh-right fh-mono fh-text">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </Panel>
  );
}

/** The last 30 readings, oldest first, charted when there are two or more. */
function HealthScoreCard({ score, history }: { score: number | null; history: HealthReading[] }) {
  const readings = useMemo(() => [...history].reverse(), [history]);
  const draw = useCallback(
    (w: number, fit: ChartFit) => drawHealthHistory(readings, w, fit),
    [readings],
  );
  return (
    <Panel title="Health Score">
      <p className="fh-customer-score">
        <span
          className={`fh-mono fh-display fh-semibold fh-tight ${
            score === null ? "fh-quiet" : healthScoreClassName(score)
          }`}
        >
          {score ?? "-"}
        </span>
        <span className="fh-small fh-quiet">/ 100</span>
      </p>
      {readings.length >= 2 ? <ChartFrame draw={draw} /> : null}
    </Panel>
  );
}

/** Held for Dustin (see the note at the top of this file). */
function HeldSections({ customer }: { customer: Loaded["customer"] }) {
  const factors = customer.healthFactors;
  return (
    <>
      <section className="fh-customer-section">
        <p className="fh-mono fh-tiny fh-quiet fh-caps">Factors</p>
        {factors.length === 0 ? (
          <p className="fh-mt-3 fh-body fh-quiet">
            No factors moved this score away from the baseline.
          </p>
        ) : (
          <ul className="cap-stack fh-mt-4" data-gap="3">
            {factors.map((f) => (
              <li key={f.signal} className="fh-customer-factor">
                <span className="fh-small fh-text">{f.detail}</span>
                <span
                  className={`fh-mono fh-small ${f.deltaPoints < 0 ? "fh-error" : "fh-success"}`}
                >
                  {f.deltaPoints > 0 ? "+" : ""}
                  {f.deltaPoints}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {customer.predictions.length > 0 ? (
        <section className="fh-customer-section">
          <p className="fh-mono fh-tiny fh-quiet fh-caps">Predictions</p>
          <Table caption="Churn predictions" captionHidden reflow className="fh-customer-table">
            <thead>
              <tr>
                <th scope="col">Predicted</th>
                <th scope="col">Score</th>
                <th scope="col">Horizon</th>
                <th scope="col">Outcome</th>
              </tr>
            </thead>
            <tbody>
              {customer.predictions.map((p, i) => (
                <tr key={i}>
                  <td className="fh-quiet">
                    {formatDate(p.predictedAt, { style: "medium" }) ?? ""}
                  </td>
                  <td data-label="Score" className="fh-mono fh-text">
                    {p.score}
                  </td>
                  <td data-label="Horizon" className="fh-quiet">
                    {p.horizonDays}d
                  </td>
                  <td data-label="Outcome" className="fh-quiet">
                    {p.realizedOutcome ?? "pending"}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </section>
      ) : null}
    </>
  );
}
