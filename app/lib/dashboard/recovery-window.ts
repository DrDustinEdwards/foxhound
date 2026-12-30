import type { DeclineCategory } from "~/lib/constants";
import { DAY_MS, HOUR_MS } from "~/lib/constants";
import { percent } from "capsomer/behavior/meter";
import { dayKey } from "@dustinedwards/site-runtime/time";

export const RECOVERY_RANGES = ["7d", "30d", "90d", "all"] as const;
export type RecoveryRange = (typeof RECOVERY_RANGES)[number];

/** Always trailing 30 days, whatever the range. */
export const SPARKLINE_TRAILING_DAYS = 30;

export const ALL_TIME = "all time";

export interface RangeResolution {
  /** Epoch ms cutoff (inclusive-from), or null for "all time". */
  cutoffMs: number | null;
  rangeDays: number;
  rangeLabel: string;
}

export function resolveRangeCutoff(range: RecoveryRange, nowMs: number): RangeResolution {
  if (range === "7d") return { cutoffMs: nowMs - 7 * DAY_MS, rangeDays: 7, rangeLabel: "7d" };
  if (range === "90d") return { cutoffMs: nowMs - 90 * DAY_MS, rangeDays: 90, rangeLabel: "90d" };
  if (range === "all") return { cutoffMs: null, rangeDays: 90, rangeLabel: ALL_TIME };
  return { cutoffMs: nowMs - 30 * DAY_MS, rangeDays: 30, rangeLabel: "30d" };
}

export function countByDay(dates: Date[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const d of dates) {
    const key = dayKey(d);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function countByDayAndCategory(
  rows: { detectedAt: Date; declineCategory: DeclineCategory }[],
): Record<DeclineCategory, Map<string, number>> {
  const byCategory: Record<string, Map<string, number>> = {};
  for (const r of rows) {
    if (!byCategory[r.declineCategory]) byCategory[r.declineCategory] = new Map();
    const m = byCategory[r.declineCategory];
    const key = dayKey(r.detectedAt);
    m.set(key, (m.get(key) ?? 0) + 1);
  }
  return byCategory as Record<DeclineCategory, Map<string, number>>;
}

export interface DailyRatePoint {
  date: string;
  /**
   * null when nothing had failed yet as of this date (a true zero state, not a
   * 0% rate).
   */
  rate: number | null;
}

/** Cumulative, so a recovery of an earlier day's failure still counts in the running total, and so does all that came
 *  before the first day drawn (all time draws the last 90). Oldest first. */
export function cumulativeRecoveryRateDaily(
  failedByDay: Map<string, number>,
  recoveredByDay: Map<string, number>,
  rangeDays: number,
  nowMs: number,
): DailyRatePoint[] {
  const points: DailyRatePoint[] = [];
  const firstDay = dayKey(new Date(nowMs - (rangeDays - 1) * DAY_MS));
  const before = (byDay: Map<string, number>) =>
    [...byDay].reduce((sum, [day, count]) => (day < firstDay ? sum + count : sum), 0);
  let cumulativeRecovered = before(recoveredByDay);
  let cumulativeFailed = before(failedByDay);
  for (let i = rangeDays - 1; i >= 0; i--) {
    const key = dayKey(new Date(nowMs - i * DAY_MS));
    cumulativeRecovered += recoveredByDay.get(key) ?? 0;
    cumulativeFailed += failedByDay.get(key) ?? 0;
    const rate = cumulativeFailed === 0 ? null : percent(cumulativeRecovered, cumulativeFailed);
    points.push({ date: key, rate });
  }
  return points;
}

export interface CategorySparklinePoint {
  date: string;
  count: number;
}

/** Trailing 30 days whatever the range; only categories present in the input appear. */
export function categorySparklineWindow(
  failedByCatByDay: Record<DeclineCategory, Map<string, number>>,
  nowMs: number,
): Record<DeclineCategory, CategorySparklinePoint[]> {
  const result: Record<string, CategorySparklinePoint[]> = {};
  for (const category of Object.keys(failedByCatByDay)) {
    const byDay = failedByCatByDay[category as DeclineCategory];
    const points: CategorySparklinePoint[] = [];
    for (let i = SPARKLINE_TRAILING_DAYS - 1; i >= 0; i--) {
      const key = dayKey(new Date(nowMs - i * DAY_MS));
      points.push({ date: key, count: byDay.get(key) ?? 0 });
    }
    result[category] = points;
  }
  return result as Record<DeclineCategory, CategorySparklinePoint[]>;
}

export interface RecoveryTimingBucket {
  dayBucket: string;
  count: number;
  percentage: number;
}

/** Days from detection to recovery, as Day 1 / 3 / 7 / 8+. */
export function recoveryTimingBuckets(recoveryDays: number[]): RecoveryTimingBucket[] {
  const buckets = { "Day 1": 0, "Day 3": 0, "Day 7": 0, "Day 8+": 0 };
  for (const d of recoveryDays) {
    if (d <= 1) buckets["Day 1"]++;
    else if (d <= 3) buckets["Day 3"]++;
    else if (d <= 7) buckets["Day 7"]++;
    else buckets["Day 8+"]++;
  }
  const total = recoveryDays.length;
  return (Object.entries(buckets) as [string, number][]).map(([dayBucket, count]) => ({
    dayBucket,
    count,
    percentage: percent(count, total),
  }));
}

export interface CategoryStat {
  total: number;
  recovered: number;
}

export interface BestCategory {
  cat: DeclineCategory;
  rate: number;
}

/** Prefers >=3 failures and >=2 recoveries; else >=2 failures, so an early account still gets a winner. */
export function bestCategory(
  categoryStats: Partial<Record<DeclineCategory, CategoryStat>>,
): BestCategory | null {
  const withRates = (Object.entries(categoryStats) as [DeclineCategory, CategoryStat][]).map(
    ([cat, v]) => ({
      cat,
      total: v.total,
      recovered: v.recovered,
      rate: percent(v.recovered, v.total),
    }),
  );
  const strictWinner = withRates
    .filter((c) => c.total >= 3 && c.recovered >= 2)
    .sort((a, b) => b.rate - a.rate)[0];
  const fallbackWinner = withRates.filter((c) => c.total >= 2).sort((a, b) => b.rate - a.rate)[0];
  const winner = strictWinner ?? fallbackWinner;
  return winner ? { cat: winner.cat, rate: winner.rate } : null;
}

export type WebhookHealthTone = "success" | "neutral" | "failure";

export interface WebhookHealth {
  tone: WebhookHealthTone;
  label: string;
}

const WEBHOOK_HEALTHY_WITHIN_MS = DAY_MS;
const WEBHOOK_QUIET_WITHIN_MS = 72 * HOUR_MS;

/** Within 24h healthy, within 72h quiet, beyond a failure. Never received (a new connection) is neutral. */
export function classifyWebhookHealth(lastWebhookAt: Date | null, nowMs: number): WebhookHealth {
  if (!lastWebhookAt) return { tone: "neutral", label: "Waiting for the first webhook" };
  const ageMs = nowMs - lastWebhookAt.getTime();
  if (ageMs <= WEBHOOK_HEALTHY_WITHIN_MS) return { tone: "success", label: "Receiving webhooks" };
  if (ageMs <= WEBHOOK_QUIET_WITHIN_MS)
    return { tone: "neutral", label: "No webhook in the last day" };
  return { tone: "failure", label: "No webhook in over 3 days" };
}

/** ALL_TIME reads "All Time" in a panel title. */
export function rangeTitle(rangeLabel: string): string {
  return rangeLabel === ALL_TIME ? "All Time" : rangeLabel;
}
