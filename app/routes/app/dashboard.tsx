import { churnRateLabel } from "~/lib/dashboard/churn-rate";
import { ChartPanel } from "capsomer/react/chart-frame";
import { Empty } from "capsomer/react/empty";
import { Panel } from "capsomer/react/panel";
import { StaticStatTile, StatTiles } from "capsomer/react/stat-tile";
import "capsomer/empty.css";
import "capsomer/panel.css";
import "capsomer/stat-tile.css";

import { ConsoleAttentionFeed, ConsoleHeroRow, ConsoleTileRow } from "~/components/console-panels";
import "~/components/charts.css";
import { accountScope } from "~/lib/auth/context";
import { drawCohorts, drawLatestMovement } from "~/lib/dashboard/console-charts";
import { mrrEmptySentence } from "~/lib/dashboard/console";
import { getConsoleView } from "~/lib/dashboard/console.server";
import { RECOVERY_FEE_LABEL } from "~/lib/dashboard/recovery-dashboard";
import { formatAmounts } from "~/lib/money/totals";
import { readRecoverySwitch } from "~/lib/settings/queries.server";
import { recoveryRateStatusTone } from "~/lib/dashboard/recovery-rate";
import { getMrrAnalytics, getRecoveryStats } from "~/lib/dashboard/stats.server";
import {
  FIRST_SNAPSHOT_SENTENCE,
  MRR_INCOMPLETE_SENTENCE,
  otherCurrencySentence,
} from "~/lib/intelligence/dashboard";
import { drawMrrTrend } from "~/lib/intelligence/dashboard-charts";
import { isCohortRows } from "~/lib/intelligence/mrr";
import { formatMoney } from "@dustinedwards/site-runtime/money";

import { ConsolePage } from "~/components/console-page";
import type { Route } from "./+types/dashboard";
import { noindexMeta } from "~/lib/seo/noindex";

// /console. Until recovery has been on, one line stands in for its figures, since a 0% rate would not be a result.
// This is the only page showing the free MRR analytics (PRICING.md) to an account without Intelligence.

export const meta = noindexMeta("Console - Foxhound");

export async function loader({ context }: Route.LoaderArgs) {
  const { auth, db, accountId } = accountScope(context);

  const nowMs = Date.now();
  const statsRead = getRecoveryStats(db, accountId, nowMs);
  // The console view gets getRecoveryStats' rate (as a promise, so reads run in parallel), so adjacent screens never show two different rates.
  const [stats, mrr, consoleView, recovery] = await Promise.all([
    statsRead,
    getMrrAnalytics(db, accountId, nowMs),
    getConsoleView(
      db,
      accountId,
      nowMs,
      statsRead.then((s) => s.recoveryRatePct),
    ),
    auth.isDemo ? null : readRecoverySwitch(db, accountId),
  ]);

  return {
    stats,
    mrr,
    consoleView,
    nowMs,
    recoveryOff: recovery?.off === true,
    neverOn: recovery?.neverOn === true,
  };
}

export default function Console({ loaderData }: Route.ComponentProps) {
  const { stats, mrr, consoleView, nowMs, recoveryOff, neverOn } = loaderData;
  const latest = mrr.latest;
  const rawCohorts = latest?.perCohortBreakdown;
  const cohortRows = isCohortRows(rawCohorts) ? rawCohorts : [];
  const trend = mrr.trend.map((s) => ({
    at: new Date(s.snapshotDate),
    totalMrrCents: s.totalMrrCents,
  }));

  return (
    <ConsolePage title="Console">
      {neverOn ? (
        <div className="fh-mb-5-5">
          <Empty
            kind="nothing-yet"
            title="Your recovery figures start when you turn recovery on."
          />
        </div>
      ) : (
        <>
          <ConsoleHeroRow hero={consoleView.hero} currency={consoleView.currency} />
          <ConsoleTileRow tiles={consoleView.tiles} nowMs={nowMs} currency={consoleView.currency} />
        </>
      )}
      <ConsoleAttentionFeed rows={consoleView.attention} recoveryOff={recoveryOff} />
      {neverOn ? null : (
        <div className="fh-mt-7-5">
          <StatTiles layout="grid" label="Recovery figures">
            <StaticStatTile
              label="Revenue recovered"
              figure={formatAmounts(stats.revenueRecovered, { currency: consoleView.currency })}
            />
            <StaticStatTile
              label="Recovery rate"
              figure={stats.recoveryRatePct === null ? "-" : `${stats.recoveryRatePct}%`}
              tone={
                stats.recoveryRatePct === null
                  ? undefined
                  : recoveryRateStatusTone(stats.recoveryRatePct)
              }
              detail={
                stats.totalFailedCount === 0
                  ? "No failed payments yet"
                  : `${stats.recoveredCount} of ${stats.totalFailedCount} recovered`
              }
            />
            <StaticStatTile
              label="Failed payments"
              figure={stats.activeFailedCount}
              detail="Currently in recovery"
            />
            <StaticStatTile
              label="Fee owed"
              figure={formatAmounts(stats.feeOwed, { currency: consoleView.currency })}
              detail={
                stats.feeOwed.length > 0 && stats.billableRevenue.length > 0
                  ? `${RECOVERY_FEE_LABEL} of ${formatAmounts(stats.billableRevenue)} recovered`
                  : "Nothing billable yet"
              }
            />
          </StatTiles>
        </div>
      )}

      <section className="fh-mt-7-5" aria-labelledby="mrr-analytics">
        <h2 id="mrr-analytics" className="fh-title fh-medium fh-text">
          MRR Analytics
        </h2>
        {latest && mrr.incomplete ? (
          <p className="fh-small fh-quiet">{MRR_INCOMPLETE_SENTENCE}</p>
        ) : null}
        {latest && mrr.otherCurrencySubscriptions > 0 ? (
          <p className="fh-small fh-quiet">
            {otherCurrencySentence(mrr.otherCurrencySubscriptions, latest.currency)}
          </p>
        ) : null}

        {latest ? (
          <div className="fh-console-charts">
            <ChartPanel
              title="MRR Trend"
              level={3}
              more={
                <span className="fh-mono fh-body fh-medium cap-num fh-text">
                  {formatMoney(latest.totalMrrCents, latest.currency)}
                </span>
              }
              gridlines="none"
              width={560}
              draw={(width, fit) => drawMrrTrend(trend, latest.currency, width, fit)}
            />

            <ChartPanel
              title="Movements (Latest Month)"
              level={3}
              gridlines="none"
              width={560}
              draw={(width, fit) => drawLatestMovement(latest, latest.currency, width, fit)}
            />

            <Panel title="Churn Rate" level={3}>
              <p className="fh-mono fh-title cap-num fh-text">
                {churnRateLabel(latest.voluntaryChurnRateBps)} voluntary,{" "}
                {churnRateLabel(latest.involuntaryChurnRateBps)} involuntary
              </p>
            </Panel>

            {cohortRows.length > 0 ? (
              <ChartPanel
                title="Cohorts"
                level={3}
                gridlines="none"
                width={560}
                draw={(width, fit) => drawCohorts(cohortRows, width, fit)}
              />
            ) : null}
          </div>
        ) : (
          <div className="fh-mt-5">
            {/* Only an account whose intelligence-sync will run is promised a date. */}
            <Empty
              kind="nothing-yet"
              title={
                mrr.incomplete
                  ? MRR_INCOMPLETE_SENTENCE
                  : mrrEmptySentence(consoleView.mrrSync, FIRST_SNAPSHOT_SENTENCE)
              }
            />
          </div>
        )}
      </section>
    </ConsolePage>
  );
}
