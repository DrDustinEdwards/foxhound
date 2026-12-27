import { Icon, iconArrowRight } from "capsomer/react/icons";
import "capsomer/banner.css";
import "capsomer/button.css";
import "capsomer/empty.css";
import "capsomer/meter.css";
import "capsomer/panel.css";
import "capsomer/row-list.css";
import "capsomer/status.css";
import "capsomer/table.css";
import "capsomer/tabs.css";
import { ButtonLink, Link } from "capsomer/react/link";
import { Banner } from "capsomer/react/banner";
import { Status } from "capsomer/react/status";
import { accountScope } from "~/lib/auth/context";
import { getRecoveryStats } from "~/lib/dashboard/stats.server";
import {
  getRecoveryDashboardWindow,
  UPCOMING_STEPS_WINDOW_MS,
} from "~/lib/dashboard/recovery-window.server";
import {
  RECOVERY_RANGES,
  resolveRangeCutoff,
  type RecoveryRange,
} from "~/lib/dashboard/recovery-window";
import {
  hoursFromMs,
  paymentStepSummary,
  roiColumn,
  type PaymentStepSummary,
  type RoiColumn,
} from "~/lib/dashboard/recovery-dashboard";
import { listStepsForFailedPayments } from "~/lib/recovery/step-queries.server";
import {
  getDeliverabilityCounts,
  listAttributedRecoveredSince,
  listBillableRecoveredForRoi,
} from "~/lib/recovery/dashboard-queries.server";
import { formatStepType } from "~/lib/recovery/labels";
import { heldReason } from "~/lib/recovery/held-reason.server";
import { readRecoverySwitch } from "~/lib/settings/queries.server";
import { ConsolePage } from "~/components/console-page";
import type { Route } from "./+types/index";
import {
  RecoveryRateChart,
  RevenueChart,
  DeclineBreakdown,
  EmailCategoryChart,
  RecoveryTimingChart,
} from "~/components/recovery-dashboard-charts";
import {
  WEBHOOK_TONE,
  RangeSelector,
  StatCardsPrimary,
  StatCardsSecondary,
  RoiWidget,
  WinBackCard,
  RecoveryQueue,
  DeliverabilityPanel,
} from "~/components/recovery-dashboard-panels";
import { PaymentsTable } from "~/components/recovery-dashboard-payments";
import { noindexMeta } from "~/lib/seo/noindex";

// /recovery/dashboard. No benchmark card: nothing writes a recovery-rate benchmark. No open-disputes card: it shows only when Disputes is inactive, which cannot happen here (app/lib/nav/manifest.ts).
// Foxhound stores no delivered event, so no delivered rate. The events consumer writes suppressions with account_id null until it maps an event back through email_sends, so the panel shows an empty state that promises nothing.

export const meta = noindexMeta("Recovery - Foxhound");

function parseRange(value: string | null): RecoveryRange {
  return (RECOVERY_RANGES as readonly string[]).includes(value ?? "")
    ? (value as RecoveryRange)
    : "30d";
}

export async function loader({ context, request }: Route.LoaderArgs) {
  const { db, accountId } = accountScope(context);
  const nowMs = Date.now();
  const range = parseRange(new URL(request.url).searchParams.get("range"));

  // `data30d` is for the stat cards and timing chart, which are always 30 days.
  const [data, data30dRaw, lifetimeStats, recovery] = await Promise.all([
    getRecoveryDashboardWindow(db, accountId, range, nowMs),
    range === "30d"
      ? Promise.resolve(null)
      : getRecoveryDashboardWindow(db, accountId, "30d", nowMs),
    getRecoveryStats(db, accountId, nowMs),
    readRecoverySwitch(db, accountId),
  ]);
  const data30d = data30dRaw ?? data;

  let roi: { thisMonth: RoiColumn; allTime: RoiColumn } | null = null;
  if (data.connection) {
    const now = new Date(nowMs);
    const firstOfMonthUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    // This month counts every attributed recovery, matured or not; all time is what Foxhound bills (matured).
    const [thisMonth, allTime] = await Promise.all([
      listAttributedRecoveredSince(db, accountId, firstOfMonthUtc),
      listBillableRecoveredForRoi(db, accountId, nowMs, null),
    ]);
    roi = { thisMonth: roiColumn(thisMonth), allTime: roiColumn(allTime) };
  }

  const [deliverability, stepRows] = await Promise.all([
    getDeliverabilityCounts(db, accountId, resolveRangeCutoff(range, nowMs).cutoffMs),
    listStepsForFailedPayments(
      db,
      accountId,
      data.recentPayments.map((p) => p.id),
    ),
  ]);
  const paymentSteps: Record<string, PaymentStepSummary> = {};
  for (const p of data.recentPayments) {
    const stepsOf = stepRows.filter((s) => s.failedPaymentId === p.id);
    paymentSteps[p.id] = {
      ...paymentStepSummary(stepsOf, formatStepType),
      heldNote: heldReason(p, stepsOf, recovery.neverOn),
    };
  }

  // totalFailedCount excludes renewal noise.
  const watchingForFailures = data.connection !== null && lifetimeStats.totalFailedCount === 0;

  return {
    data,
    data30d,
    roi,
    watchingForFailures,
    range,
    nowMs,
    queueHours: hoursFromMs(UPCOMING_STEPS_WINDOW_MS),
    paymentSteps,
    deliverability,
  };
}

export default function RecoveryDashboard({ loaderData }: Route.ComponentProps) {
  const {
    data,
    data30d,
    roi,
    watchingForFailures,
    range,
    nowMs,
    queueHours,
    paymentSteps,
    deliverability,
  } = loaderData;

  return (
    <ConsolePage
      title="Dashboard"
      actions={
        data.connection ? (
          <div className="fh-recovery-head-end">
            <p className="fh-tiny fh-quiet">
              Connected &middot; {data.connection.name ?? data.connection.stripeUserId}
            </p>
            <RangeSelector range={range} />
            {data.webhookHealth ? (
              <Status tone={WEBHOOK_TONE[data.webhookHealth.tone]}>
                {data.webhookHealth.label}
              </Status>
            ) : null}
            {data.lastRecoveryAgo ? (
              <p className="fh-tiny fh-quiet">
                Last recovery <span className="fh-success">{data.lastRecoveryAgo}</span>
              </p>
            ) : null}
          </div>
        ) : null
      }
    >
      {data.connection === null || watchingForFailures ? (
        <div className="fh-mb-5-5">
          {data.connection === null ? (
            <Banner
              tone="neutral"
              actions={
                <ButtonLink to="/connect" variant="primary" size="sm">
                  Connect Stripe
                </ButtonLink>
              }
            >
              Foxhound finds failed payments once your Stripe account is connected.
            </Banner>
          ) : (
            <Banner tone="neutral">
              No failed payments yet. Foxhound reads your last 30 days when you connect, then
              watches for new ones.
            </Banner>
          )}
        </div>
      ) : null}

      <div className="fh-mb-5-5">
        <StatCardsPrimary w={data30d} />
      </div>

      {roi ? (
        <div className="fh-mb-5-5">
          <RoiWidget roi={roi} currency={data.currency} />
        </div>
      ) : null}

      <div className="fh-recovery-pair">
        <RecoveryRateChart w={data} />
        <RevenueChart w={data} nowMs={nowMs} />
      </div>

      <div className="fh-mb-5-5">
        <p className="fh-mb-4 fh-tiny fh-medium fh-quiet fh-caps">Decline analysis</p>
        <div className="fh-recovery-declines">
          <div className="fh-recovery-declines-main">
            <DeclineBreakdown w={data} />
          </div>
          <div className="fh-recovery-declines-side">
            <EmailCategoryChart w={data} />
          </div>
        </div>
      </div>

      <div className="fh-recovery-charts">
        <RecoveryTimingChart w={data30d} />
        <WinBackCard w={data} />
      </div>

      <div className="fh-mb-5-5">
        <RecoveryQueue w={data} nowMs={nowMs} hours={queueHours} />
      </div>

      <div className="fh-mb-5-5">
        <StatCardsSecondary w={data30d} />
      </div>

      <DeliverabilityPanel counts={deliverability} rangeLabel={data.rangeLabel} />

      <PaymentsTable w={data} steps={paymentSteps} nowMs={nowMs} />
      <div className="fh-mt-4 fh-right">
        <Link
          to="/recovery/payments"
          aria-label="View all failed payments"
          className="fh-small fh-brand"
        >
          View all payments{" "}
          <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine fh-inline-icon" />
        </Link>
      </div>
    </ConsolePage>
  );
}
