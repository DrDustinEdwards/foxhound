import { and, asc, desc, eq, gt, gte, isNotNull, not, sql } from "drizzle-orm";
import {
  accounts,
  customerContext,
  healthScoreHistory,
  mrrSnapshots,
  predictions,
  type Db,
} from "~/db";
import { DAY_MS, HEALTH_SCORE_AT_RISK_THRESHOLD } from "~/lib/constants";
import { dayKey } from "@dustinedwards/site-runtime/time";
import { inLatestCurrency } from "./mrr";
import type { ChurnRatePointLike } from "./churn";
import { sampleEveryNth, type HealthDay } from "./dashboard";
import { healthScoreBand, WATCH_CEILING, type HealthScoreBand } from "./health-band";
import { accountProcessingEligibleCondition } from "~/lib/cron/due-steps";
import { accountMoneyCurrency, healthBandCondition } from "./directory.server";
import { inAccountCurrency } from "./recommendations.server";

/** Every daily snapshot; the NRR card samples it and the movement card sums it by week. */
const MRR_CHART_DAYS = 90;
export interface MrrSnapshotPoint {
  at: Date;
  totalMrrCents: number;
  activeCustomersCount: number;
  /** Null with no prior period (first sync), so it is not drawn as total churn. */
  nrrPct: number | null;
  newMrrCents: number;
  expansionMrrCents: number;
  reactivationMrrCents: number;
  contractionMrrCents: number;
  churnMrrCents: number;
  /** Plan name to MRR cents. */
  perPlanBreakdown: unknown;
  currency: string;
}

export async function getMrrSnapshotSeries(
  db: Db,
  accountId: string,
  nowMs: number,
): Promise<MrrSnapshotPoint[]> {
  const cutoff = new Date(nowMs - MRR_CHART_DAYS * DAY_MS);

  const rows = await db
    .select({
      snapshotDate: mrrSnapshots.snapshotDate,
      totalMrrCents: mrrSnapshots.totalMrrCents,
      activeCustomersCount: mrrSnapshots.activeCustomersCount,
      perPlanBreakdown: mrrSnapshots.perPlanBreakdown,
      currency: mrrSnapshots.currency,
      netRevenueRetentionBps: mrrSnapshots.netRevenueRetentionBps,
      newMrrCents: mrrSnapshots.newMrrCents,
      expansionMrrCents: mrrSnapshots.expansionMrrCents,
      reactivationMrrCents: mrrSnapshots.reactivationMrrCents,
      contractionMrrCents: mrrSnapshots.contractionMrrCents,
      churnMrrCents: mrrSnapshots.churnMrrCents,
    })
    .from(mrrSnapshots)
    .where(and(eq(mrrSnapshots.accountId, accountId), gte(mrrSnapshots.snapshotDate, cutoff)))
    .orderBy(asc(mrrSnapshots.snapshotDate));

  return inLatestCurrency(rows).map((r) => ({
    at: r.snapshotDate,
    totalMrrCents: r.totalMrrCents,
    activeCustomersCount: r.activeCustomersCount,
    nrrPct: r.netRevenueRetentionBps === null ? null : r.netRevenueRetentionBps / 100,
    newMrrCents: r.newMrrCents,
    expansionMrrCents: r.expansionMrrCents,
    reactivationMrrCents: r.reactivationMrrCents,
    contractionMrrCents: r.contractionMrrCents,
    churnMrrCents: r.churnMrrCents,
    perPlanBreakdown: r.perPlanBreakdown,
    currency: r.currency,
  }));
}

/** A run stamps the customers it read and, only when that was all of them, a snapshot of the same instant. Customers newer
 *  than every snapshot mean the last run was cut short. An account the nightly run skips is not incomplete. */
export async function isMrrIncomplete(db: Db, accountId: string): Promise<boolean> {
  const [row] = await db
    .select({
      incomplete: sql<number>`max(${customerContext.lastSeenAt}) > coalesce((select max(${mrrSnapshots.snapshotDate}) from ${mrrSnapshots} where ${mrrSnapshots.accountId} = ${accountId}), 0)`,
    })
    .from(customerContext)
    .innerJoin(accounts, eq(accounts.id, customerContext.accountId))
    .where(and(eq(customerContext.accountId, accountId), accountProcessingEligibleCondition()));
  return Boolean(row?.incomplete);
}

/** Live subscriptions that no MRR figure counts, being in another currency than the account's. */
export async function countOtherCurrencySubscriptions(db: Db, accountId: string): Promise<number> {
  const [row] = await db
    .select({
      count: sql<number>`coalesce(sum(${customerContext.activeSubscriptionsCount}), 0)`,
    })
    .from(customerContext)
    .where(and(eq(customerContext.accountId, accountId), not(inAccountCurrency)));
  return Number(row?.count ?? 0);
}

const HEALTH_DISTRIBUTION_DAYS = 90;
/** Every 7th day keeps the x axis readable across the window. */
const HEALTH_DISTRIBUTION_SAMPLE_STRIDE = 7;

/** The bands are `healthScoreBand`, the same as everywhere else. */
export async function getHealthDistribution(
  db: Db,
  accountId: string,
  nowMs: number,
): Promise<HealthDay[]> {
  const cutoff = new Date(nowMs - HEALTH_DISTRIBUTION_DAYS * DAY_MS);

  const rows = await db
    .select({
      recordedAt: healthScoreHistory.recordedAt,
      healthScore: healthScoreHistory.healthScore,
    })
    .from(healthScoreHistory)
    .where(
      and(eq(healthScoreHistory.accountId, accountId), gte(healthScoreHistory.recordedAt, cutoff)),
    )
    .orderBy(asc(healthScoreHistory.recordedAt));

  const byDay = new Map<string, HealthDay>();
  for (const row of rows) {
    const date = dayKey(row.recordedAt, "UTC");
    let day = byDay.get(date);
    if (!day) {
      day = { date, atRisk: 0, watch: 0, healthy: 0 };
      byDay.set(date, day);
    }
    const band = healthScoreBand(row.healthScore);
    if (band === "at_risk") day.atRisk += 1;
    else if (band === "watch") day.watch += 1;
    else day.healthy += 1;
  }

  const days = Array.from(byDay.values()).sort((a, b) => a.date.localeCompare(b.date));
  return sampleEveryNth(days, HEALTH_DISTRIBUTION_SAMPLE_STRIDE);
}

const CHURN_TOP_HIGH_RISK_LIMIT = 20;

const CHURN_CHART_DAYS = 90;

interface ChurnBand {
  band: HealthScoreBand;
  customerCount: number;
  mrrCents: number;
}

interface ChurnHighRiskRow {
  stripeCustomerId: string;
  customerName: string | null;
  currentPlanName: string | null;
  healthScore: number;
  mrrContributionCents: number;
}

export interface ChurnView {
  /** What every MRR figure here is in: the account's currency. */
  currency: string;
  bands: ChurnBand[];
  /** The sum across bands, so shares sum to 100%. Paying, scored customers only. */
  scoredMrrCents: number;
  scoredCustomerCount: number;
  topHighRisk: ChurnHighRiskRow[];
  ratePoints: ChurnRatePointLike[];
  outcomes: PredictionOutcomeBand[];
}

interface PredictionOutcomeBand {
  band: HealthScoreBand;
  graded: number;
  churned: number;
}

/** The backing for the bands' churn claim. */
async function getPredictionOutcomes(db: Db, accountId: string): Promise<PredictionOutcomeBand[]> {
  const band = sql<HealthScoreBand>`case when ${predictions.score} < ${HEALTH_SCORE_AT_RISK_THRESHOLD} then 'at_risk' when ${predictions.score} < ${WATCH_CEILING} then 'watch' else 'healthy' end`;
  const rows = await db
    .select({
      band,
      graded: sql<number>`count(*)`,
      churned: sql<number>`sum(case when ${predictions.realizedOutcome} = 'churned' then 1 else 0 end)`,
    })
    .from(predictions)
    .where(and(eq(predictions.accountId, accountId), isNotNull(predictions.gradedAt)))
    .groupBy(band);
  return rows.map((r) => ({ band: r.band, graded: Number(r.graded), churned: Number(r.churned) }));
}

/** Customers who pay today in the account's currency, as the dashboard counts active: a canceled one keeps a score with no MRR to lose and
 *  would make the bands exceed the active count. */
const payingCustomer = (accountId: string) =>
  and(
    eq(customerContext.accountId, accountId),
    gt(customerContext.mrrContributionCents, 0),
    inAccountCurrency,
  );

async function getChurnBands(db: Db, accountId: string): Promise<ChurnBand[]> {
  const bands: HealthScoreBand[] = ["at_risk", "watch", "healthy"];
  return Promise.all(
    bands.map(async (band) => {
      const [row] = await db
        .select({
          customerCount: sql<number>`count(*)`,
          mrrCents: sql<number>`coalesce(sum(${customerContext.mrrContributionCents}), 0)`,
        })
        .from(customerContext)
        .where(and(payingCustomer(accountId), healthBandCondition(band)));
      return {
        band,
        customerCount: Number(row?.customerCount ?? 0),
        mrrCents: Number(row?.mrrCents ?? 0),
      };
    }),
  );
}

/** Bands come from healthScoreBand, the same thresholds as the overview's MRR-at-risk and the directory filter. */
export async function getChurnView(db: Db, accountId: string, nowMs: number): Promise<ChurnView> {
  const chartCutoff = new Date(nowMs - CHURN_CHART_DAYS * DAY_MS);

  const [currency, bands, outcomes, topHighRisk, snapshots] = await Promise.all([
    accountMoneyCurrency(db, accountId),
    getChurnBands(db, accountId),
    getPredictionOutcomes(db, accountId),
    db
      .select({
        stripeCustomerId: customerContext.stripeCustomerId,
        customerName: customerContext.customerName,
        currentPlanName: customerContext.currentPlanName,
        healthScore: customerContext.healthScore,
        mrrContributionCents: customerContext.mrrContributionCents,
      })
      .from(customerContext)
      .where(and(payingCustomer(accountId), healthBandCondition("at_risk")))
      .orderBy(desc(customerContext.mrrContributionCents))
      .limit(CHURN_TOP_HIGH_RISK_LIMIT),
    db
      .select({
        snapshotDate: mrrSnapshots.snapshotDate,
        voluntaryChurnRateBps: mrrSnapshots.voluntaryChurnRateBps,
        involuntaryChurnRateBps: mrrSnapshots.involuntaryChurnRateBps,
      })
      .from(mrrSnapshots)
      .where(
        and(eq(mrrSnapshots.accountId, accountId), gte(mrrSnapshots.snapshotDate, chartCutoff)),
      )
      .orderBy(asc(mrrSnapshots.snapshotDate)),
  ]);

  return {
    currency,
    bands,
    outcomes,
    scoredMrrCents: bands.reduce((sum, b) => sum + b.mrrCents, 0),
    scoredCustomerCount: bands.reduce((sum, b) => sum + b.customerCount, 0),
    topHighRisk: topHighRisk.map((r) => ({
      stripeCustomerId: r.stripeCustomerId,
      customerName: r.customerName,
      currentPlanName: r.currentPlanName,
      // The band predicate guarantees a non-null score; the column is nullable, so coalesce.
      healthScore: r.healthScore ?? 0,
      mrrContributionCents: r.mrrContributionCents ?? 0,
    })),
    // bps -> percent. A null rate stays null: "no rate yet" is not "0% churn".
    ratePoints: sampleEveryNth(snapshots).map((s) => ({
      at: s.snapshotDate,
      voluntaryPct: s.voluntaryChurnRateBps === null ? null : s.voluntaryChurnRateBps / 100,
      involuntaryPct: s.involuntaryChurnRateBps === null ? null : s.involuntaryChurnRateBps / 100,
    })),
  };
}
