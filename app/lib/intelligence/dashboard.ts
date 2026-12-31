import { describeSeries } from "capsomer/behavior/chart-frame";
import { formatDate } from "capsomer/behavior/time";
import { plural } from "@drdustinedwards/site-helpers/text";
import { DAY_MS } from "~/lib/constants";
import { formatMoneyShort } from "@dustinedwards/site-runtime/money";
import { monthKey } from "@dustinedwards/site-runtime/time";

// Shared by the dashboard page and its tests; no server import, the page bundles this for the browser.

export function shiftMonth(yyyymm: string, delta: number): string {
  const [y, m] = yyyymm.split("-");
  return monthKey(new Date(Date.UTC(Number(y), Number(m) - 1 + delta, 1)));
}

export function monthLabel(yyyymm: string): string {
  const [y, m] = yyyymm.split("-");
  return formatDate(Date.UTC(Number(y), Number(m) - 1, 1), { style: "monthYear" }) ?? "";
}

/** The first snapshot is the nightly intelligence run (CRON_SCHEDULE_DAILY). */
export const FIRST_SNAPSHOT_SENTENCE = "The first snapshot runs tonight. Check back tomorrow.";

/** Shown wherever MRR is, when the latest nightly run did not reach every customer (trends.server.ts isMrrIncomplete). */
export const MRR_INCOMPLETE_SENTENCE =
  "The last nightly update could not read every Stripe customer on this account, so total MRR is not up to date. Health scores cover only the customers it read.";

/** Shown wherever MRR is; null when nothing is left out. */
export function otherCurrencySentence(subscriptions: number, currency: string): string | null {
  if (subscriptions === 0) return null;
  const left = `${plural(subscriptions, "subscription")} in other currencies ${subscriptions === 1 ? "is" : "are"}`;
  return `MRR counts ${currency.toUpperCase()} subscriptions only: ${left} left out.`;
}

/** Every `stride`th item plus the last, keeping the newest day. */
export function sampleEveryNth<T>(items: readonly T[], stride = 7): T[] {
  return items.filter((_, i) => i % stride === 0 || i === items.length - 1);
}

interface DailyPoint {
  at: Date;
  totalMrrCents: number;
  newMrrCents: number;
}

/** Null with fewer than two snapshots. */
export function dayOverDayCents(points: readonly DailyPoint[]): number | null {
  const last = points[points.length - 1];
  const prior = points[points.length - 2];
  return last && prior ? last.totalMrrCents - prior.totalMrrCents : null;
}

/** New MRR summed over this UTC month's snapshots. */
export function newMrrMonthToDateCents(points: readonly DailyPoint[], nowMs: number): number {
  const month = monthKey(new Date(nowMs));
  return points.filter((p) => monthKey(p.at) === month).reduce((sum, p) => sum + p.newMrrCents, 0);
}

/** The sign is shown both ways so a fall does not read as a rise. */
export function signedMoney(cents: number, currency: string): string {
  return `${cents < 0 ? "-" : "+"}${formatMoneyShort(Math.abs(cents), currency)}`;
}

export interface MovementWeek {
  at: Date;
  newMrrCents: number;
  expansionMrrCents: number;
  reactivationMrrCents: number;
  contractionMrrCents: number;
  churnMrrCents: number;
}

function weekStart(at: Date): number {
  const day = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  return day - ((at.getUTCDay() + 6) % 7) * DAY_MS;
}

/** Summed, not sampled: every 7th day would drop six in seven. */
export function weeklyMovements(points: readonly MovementWeek[]): MovementWeek[] {
  const weeks = new Map<number, MovementWeek>();
  for (const p of points) {
    const key = weekStart(p.at);
    const w = weeks.get(key) ?? {
      at: new Date(key),
      newMrrCents: 0,
      expansionMrrCents: 0,
      reactivationMrrCents: 0,
      contractionMrrCents: 0,
      churnMrrCents: 0,
    };
    w.newMrrCents += p.newMrrCents;
    w.expansionMrrCents += p.expansionMrrCents;
    w.reactivationMrrCents += p.reactivationMrrCents;
    w.contractionMrrCents += p.contractionMrrCents;
    w.churnMrrCents += p.churnMrrCents;
    weeks.set(key, w);
  }
  return [...weeks.values()].sort((a, b) => a.at.getTime() - b.at.getTime());
}

export interface PlanRow {
  plan: string;
  mrrCents: number;
}

const UNNAMED_PLAN_KEY = "unknown";

/** From per_plan_breakdown, largest first; anything not an object of numbers reads as no plans. */
export function planBreakdownRows(raw: unknown): PlanRow[] {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return [];
  return Object.entries(raw as Record<string, unknown>)
    .filter((e): e is [string, number] => typeof e[1] === "number" && e[1] > 0)
    .map(([plan, mrrCents]) => ({
      plan: plan === UNNAMED_PLAN_KEY ? "Unknown plan" : plan,
      mrrCents,
    }))
    .sort((a, b) => b.mrrCents - a.mrrCents);
}

export type GenerateReportError =
  | "invalid_month"
  | "not_current_month"
  | "rate_limited"
  | "invalid_intent"
  | "demo_read_only"
  | "server_error";

const ERROR_MESSAGES: Partial<Record<GenerateReportError, string>> = {
  rate_limited: "You hit the hourly generation limit. Try again later.",
  invalid_month: "Invalid month.",
  not_current_month: "Only this month's report can be generated.",
};

export const GENERATE_REPORT_ERROR_STATUS: Record<GenerateReportError, number> = {
  invalid_intent: 400,
  invalid_month: 400,
  not_current_month: 400,
  demo_read_only: 403,
  rate_limited: 429,
  server_error: 500,
};

export function narrativeErrorMessage(code: string | undefined): string {
  return (
    (code && ERROR_MESSAGES[code as GenerateReportError]) ||
    "Could not generate the report. Try again or contact support."
  );
}

export interface MrrPoint {
  at: Date;
  totalMrrCents: number;
}

const day = (at: Date) => formatDate(at, { style: "monthDay" }) ?? "";

export function mrrTrendAlt(points: readonly MrrPoint[], currency: string): string {
  return describeSeries({
    what: "MRR",
    x: points.map((p) => day(p.at)),
    values: points.map((p) => p.totalMrrCents),
    format: (c) => formatMoneyShort(c, currency),
    at: "on",
  });
}

export function formatPct(value: number): string {
  return `${Math.round(value * 10) / 10}%`;
}

export function nrrAlt(points: readonly { at: Date; nrrPct: number | null }[]): string {
  const present = points.filter((p): p is { at: Date; nrrPct: number } => p.nrrPct !== null);
  if (!present.length) return "Net revenue retention: no figure yet.";
  return `${describeSeries({
    what: "Net revenue retention by week",
    x: present.map((p) => day(p.at)),
    values: present.map((p) => p.nrrPct),
    format: formatPct,
    at: "on",
    empty: "Net revenue retention by week: 0%.",
  })} 100% is the line.`;
}

export function movementAlt(points: readonly MovementWeek[], currency: string): string {
  const last = points[points.length - 1];
  if (!last) return "MRR movement: no snapshots yet.";
  const m = (c: number) => formatMoneyShort(c, currency);
  return (
    `MRR movement by week. Week of ${day(last.at)}: new ${m(last.newMrrCents)}, ` +
    `expansion ${m(last.expansionMrrCents)}, reactivation ${m(last.reactivationMrrCents)}, ` +
    `contraction ${m(last.contractionMrrCents)}, churn ${m(last.churnMrrCents)}.`
  );
}

export function planAlt(rows: readonly PlanRow[], currency: string): string {
  if (rows.length === 0) return "MRR by plan: no plans with MRR.";
  return `MRR by plan, largest first: ${rows.map((r) => `${r.plan} ${formatMoneyShort(r.mrrCents, currency)}`).join(", ")}.`;
}

/** One day's customer count in each health band. */
export interface HealthDay {
  date: string;
  atRisk: number;
  watch: number;
  healthy: number;
}

export function healthAlt(days: readonly HealthDay[]): string {
  const last = days[days.length - 1];
  if (!last) return "Customer health distribution: no scores yet.";
  return (
    `Customers per health band over 90 days. Latest, ${formatDate(new Date(`${last.date}T00:00:00Z`), { style: "monthDay" }) ?? ""}: ` +
    `${last.atRisk} at risk, ${last.watch} watch, ${last.healthy} healthy.`
  );
}
