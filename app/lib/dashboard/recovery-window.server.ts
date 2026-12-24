import { relative, toMs } from "capsomer/behavior/time";
import type { Db } from "~/db";
import { DAY_MS, DECLINE_CATEGORIES, type DeclineCategory, HOUR_MS } from "~/lib/constants";
import { isCardExpiringSoon } from "~/lib/recovery/expiring-card";
import { listActiveFailedPayments, type FailedPaymentRow } from "~/lib/recovery/queries.server";
import {
  listExpiringCardAlerts,
  listStepsForFailedPayments,
} from "~/lib/recovery/step-queries.server";
import { startOfUtcMonthMs } from "~/lib/billing/preview.server";
import { heldReason } from "~/lib/recovery/held-reason.server";
import { formatStepType } from "~/lib/recovery/labels";
import {
  countActiveWinbacks,
  countFailuresByCustomer,
  getConnectionSummary,
  getMostRecentRecoveryAt,
  listAttributedRecoveredSince,
  listBillableRecoveredForRoi,
  listExecutedEmailSteps,
  listFailuresWithOutcome,
  listRecentFailedPayments,
  listRecoveredWithFailureContext,
  listReactivatedWinbacks,
  listUpcomingSteps,
  type ConnectionSummary,
  type UpcomingStepRow,
} from "~/lib/recovery/dashboard-queries.server";
import { accountMoneyCurrency } from "~/lib/intelligence/directory.server";
import { groupSumByCurrency, type CurrencyAmount } from "~/lib/money/totals";
import {
  bestCategory,
  categorySparklineWindow,
  classifyWebhookHealth,
  type CategorySparklinePoint,
  countByDay,
  countByDayAndCategory,
  cumulativeRecoveryRateDaily,
  type DailyRatePoint,
  type RecoveryTimingBucket,
  recoveryTimingBuckets,
  resolveRangeCutoff,
  type RecoveryRange,
  SPARKLINE_TRAILING_DAYS,
  type WebhookHealth,
} from "./recovery-window";
import { paymentStepSummary, roiColumn, type PaymentStepSummary } from "./recovery-dashboard";
import { percent } from "capsomer/behavior/meter";

export const UPCOMING_STEPS_WINDOW_MS = 48 * HOUR_MS;

export interface RecoveryDashboardWindow {
  rangeLabel: string;
  rangeDays: number;
  /** The account's currency: a money figure with nothing in it reads as zero in it. */
  currency: string;

  // Stat cards, scoped to this call's range.
  totalFailedCount: number;
  recoveredCount: number;
  recoveryRatePct: number | null;
  recoveredRevenue: CurrencyAmount[];
  recoveryDaysCount: number;
  avgDaysToRecovery: number | null;
  recoveryTimingBuckets: RecoveryTimingBucket[];

  // Current-state facts: naturally range-invariant, "right now" not "in range".
  activePaymentsCount: number;
  atRiskRevenue: CurrencyAmount[];
  activeWinbacksCount: number;
  expiringCardsCount: number;
  connection: ConnectionSummary | null;
  webhookHealth: WebhookHealth | null;
  lastRecoveryAgo: string | null;
  upcomingSteps: UpcomingStepRow[];

  // Decline analysis, scoped to this call's range (categorySparkline is the one
  // exception: always a genuine trailing 30 days, see recovery-window.ts).
  categoryBreakdown: Partial<Record<DeclineCategory, number>>;
  categoryStats: Partial<Record<DeclineCategory, { total: number; recovered: number }>>;
  bestCategory: { cat: DeclineCategory; rate: number } | null;
  categorySparkline: Partial<Record<DeclineCategory, CategorySparklinePoint[]>>;
  recoveryRateDaily: DailyRatePoint[];

  emailCategoryPerformance: {
    category: DeclineCategory;
    openRatePct: number;
    clickRatePct: number;
    emailCount: number;
  }[];
  /**
   * The same engagement, counted over email steps executed inside this call's
   * range: the "Emails sent" stat card reads it from the 30-day window, as
   * every stat card does.
   */
  emailsSentInRange: { sent: number; openRatePct: number; clickRatePct: number };

  // Win-back reactivation, scoped to this call's range.
  reactivatedCount: number;
  reactivatedRevenue: CurrencyAmount[];

  // Recent-activity preview, scoped to this call's range.
  recentPayments: FailedPaymentRow[];
  previousFailureCounts: Record<string, number>;
  recoveredPayments: { recoveredAt: Date; amountCents: number; currency: string }[];
}

export async function getRecoveryDashboardWindow(
  db: Db,
  accountId: string,
  range: RecoveryRange,
  nowMs: number,
): Promise<RecoveryDashboardWindow> {
  const { cutoffMs, rangeDays, rangeLabel } = resolveRangeCutoff(range, nowMs);
  const sparklineCutoffMs = nowMs - SPARKLINE_TRAILING_DAYS * DAY_MS;

  const [
    failuresWithOutcome,
    sparklineFailures,
    recovered,
    activePayments,
    emailSteps,
    reactivated,
    activeWinbacksCount,
    expiringCards,
    connection,
    lastRecoveryAt,
    upcomingSteps,
    recentPayments,
    currency,
  ] = await Promise.all([
    listFailuresWithOutcome(db, accountId, cutoffMs),
    listFailuresWithOutcome(db, accountId, sparklineCutoffMs),
    listRecoveredWithFailureContext(db, accountId, cutoffMs),
    listActiveFailedPayments(db, accountId),
    listExecutedEmailSteps(db, accountId),
    listReactivatedWinbacks(db, accountId, cutoffMs),
    countActiveWinbacks(db, accountId),
    listExpiringCardAlerts(db, accountId),
    getConnectionSummary(db, accountId),
    getMostRecentRecoveryAt(db, accountId),
    listUpcomingSteps(db, accountId, nowMs, UPCOMING_STEPS_WINDOW_MS),
    listRecentFailedPayments(db, accountId, cutoffMs),
    accountMoneyCurrency(db, accountId),
  ]);

  const previousFailureCounts = await countFailuresByCustomer(db, accountId, [
    ...new Set(recentPayments.map((p) => p.stripeCustomerId)),
  ]);

  const categoryBreakdown: Partial<Record<DeclineCategory, number>> = {};
  const categoryStats: Partial<Record<DeclineCategory, { total: number; recovered: number }>> = {};
  let recoveredInCohortCount = 0;
  for (const row of failuresWithOutcome) {
    categoryBreakdown[row.declineCategory] = (categoryBreakdown[row.declineCategory] ?? 0) + 1;
    const stat = categoryStats[row.declineCategory] ?? { total: 0, recovered: 0 };
    stat.total++;
    if (row.recoveredAt) {
      stat.recovered++;
      recoveredInCohortCount++;
    }
    categoryStats[row.declineCategory] = stat;
  }

  // Time to recovery reads the windowed recoveries, not the detected-at cohort
  // above: it is about the recovery events in this window, as recoveredRevenue
  // is, not about the failures that started in it.
  const recoveryDays = recovered
    .map((r) => (r.recoveredAt.getTime() - r.detectedAt.getTime()) / DAY_MS)
    .filter((d) => d >= 0);
  const avgDaysToRecovery =
    recoveryDays.length > 0
      ? Math.round((recoveryDays.reduce((a, b) => a + b, 0) / recoveryDays.length) * 10) / 10
      : null;

  // The daily rate line ends at the headline recovery rate, so it must share
  // that stat's cohort. Both series come from failuresWithOutcome, so every row
  // in recoveredByDay is already in failedByDay by that day, and the cumulative
  // recovered count can never pass the cumulative failed count.
  const failedByDay = countByDay(failuresWithOutcome.map((r) => r.detectedAt));
  const recoveredByDay = countByDay(
    failuresWithOutcome
      .filter((r): r is typeof r & { recoveredAt: Date } => r.recoveredAt !== null)
      .map((r) => r.recoveredAt),
  );
  const recoveryRateDaily = cumulativeRecoveryRateDaily(
    failedByDay,
    recoveredByDay,
    rangeDays,
    nowMs,
  );

  const sparklineByCatByDay = countByDayAndCategory(sparklineFailures);
  const categorySparkline = categorySparklineWindow(sparklineByCatByDay, nowMs);

  const emailBuckets: Partial<
    Record<DeclineCategory, { sent: number; opened: number; clicked: number }>
  > = {};
  for (const step of emailSteps) {
    const bucket = emailBuckets[step.declineCategory] ?? { sent: 0, opened: 0, clicked: 0 };
    bucket.sent++;
    if (step.openedAt) bucket.opened++;
    if (step.clickedAt) bucket.clicked++;
    emailBuckets[step.declineCategory] = bucket;
  }
  const emailCategoryPerformance = DECLINE_CATEGORIES.filter((c) => emailBuckets[c]).map(
    (category) => {
      const b = emailBuckets[category]!;
      return {
        category,
        openRatePct: percent(b.opened, b.sent),
        clickRatePct: percent(b.clicked, b.sent),
        emailCount: b.sent,
      };
    },
  );
  const stepsInRange =
    cutoffMs === null
      ? emailSteps
      : emailSteps.filter((s) => s.executedAt !== null && s.executedAt.getTime() >= cutoffMs);
  const sentInRange = stepsInRange.length;
  const emailsSentInRange = {
    sent: sentInRange,
    openRatePct: percent(stepsInRange.filter((s) => s.openedAt).length, sentInRange),
    clickRatePct: percent(stepsInRange.filter((s) => s.clickedAt).length, sentInRange),
  };

  const activePaymentsCount = activePayments.length;
  const atRiskRevenue = groupSumByCurrency(
    activePayments.map((r) => ({ currency: r.currency, cents: r.amountCents })),
  );
  const expiringCardsCount = expiringCards.filter((c) =>
    isCardExpiringSoon(c.expiresYear, c.expiresMonth, new Date(nowMs)),
  ).length;
  const webhookHealth = connection ? classifyWebhookHealth(connection.lastWebhookAt, nowMs) : null;
  const lastRecoveryAgo = relative(toMs(lastRecoveryAt), nowMs, "UTC", { granularity: "day" });

  return {
    rangeLabel,
    rangeDays,
    currency,
    totalFailedCount: failuresWithOutcome.length,
    recoveredCount: recoveredInCohortCount,
    recoveryRatePct:
      failuresWithOutcome.length > 0
        ? percent(recoveredInCohortCount, failuresWithOutcome.length)
        : null,
    recoveredRevenue: groupSumByCurrency(
      recovered.map((r) => ({ currency: r.currency, cents: r.amountCents })),
    ),
    recoveryDaysCount: recoveryDays.length,
    avgDaysToRecovery,
    recoveryTimingBuckets: recoveryTimingBuckets(recoveryDays),
    activePaymentsCount,
    atRiskRevenue,
    activeWinbacksCount,
    expiringCardsCount,
    connection,
    webhookHealth,
    lastRecoveryAgo,
    upcomingSteps,
    categoryBreakdown,
    categoryStats,
    bestCategory: bestCategory(categoryStats),
    categorySparkline,
    recoveryRateDaily,
    emailCategoryPerformance,
    emailsSentInRange,
    reactivatedCount: reactivated.length,
    reactivatedRevenue: groupSumByCurrency(
      reactivated
        .filter(
          (r): r is { amountCents: number; currency: string } =>
            r.amountCents != null && r.currency != null,
        )
        .map((r) => ({ cents: r.amountCents, currency: r.currency })),
    ),
    recentPayments,
    previousFailureCounts,
    recoveredPayments: recovered.map((r) => ({
      recoveredAt: r.recoveredAt,
      amountCents: r.amountCents,
      currency: r.currency,
    })),
  };
}

/** The revenue block's figures: this month is every attributed recovery since the 1st (UTC), matured or not; all time is what Foxhound bills (matured). */
export async function getRecoveryRoi(db: Db, accountId: string, nowMs: number) {
  const [thisMonth, allTime] = await Promise.all([
    listAttributedRecoveredSince(db, accountId, startOfUtcMonthMs(nowMs)),
    listBillableRecoveredForRoi(db, accountId, nowMs, null),
  ]);
  return { thisMonth: roiColumn(thisMonth), allTime: roiColumn(allTime) };
}

/** The Steps column of the failed-payments table: each payment's steps done, total, next step and held note. */
export async function getPaymentStepSummaries(
  db: Db,
  accountId: string,
  payments: readonly FailedPaymentRow[],
): Promise<Record<string, PaymentStepSummary>> {
  const stepRows = await listStepsForFailedPayments(
    db,
    accountId,
    payments.map((p) => p.id),
  );
  const summaries: Record<string, PaymentStepSummary> = {};
  for (const p of payments) {
    const stepsOf = stepRows.filter((s) => s.failedPaymentId === p.id);
    summaries[p.id] = {
      ...paymentStepSummary(stepsOf, formatStepType),
      heldNote: heldReason(p, stepsOf),
    };
  }
  return summaries;
}
