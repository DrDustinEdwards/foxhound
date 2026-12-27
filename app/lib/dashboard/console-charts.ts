import { barChart } from "enarratio/lite/bar";
import type { ChartFit } from "capsomer/react/chart-frame";

import type { CohortRow } from "~/lib/intelligence/mrr";
import { formatMoneyShort, fromMajorUnits } from "@dustinedwards/site-runtime/money";

import { mrrMovementAlt, mrrMovementBars, type MovementTotals } from "./console";

// The console's two own MRR charts, drawn by Enarratio.

/** As the Intelligence dashboard colors the same series. */
const MOVEMENT_COLORS: Record<string, string> = {
  New: "var(--green)",
  Expand: "var(--blue)",
  Contract: "var(--orange)",
  Churn: "var(--red)",
  Reactivate: "var(--purple)",
};

export function drawLatestMovement(
  m: MovementTotals,
  currency: string,
  width: number,
  fit: ChartFit = {},
): string {
  const bars = mrrMovementBars(m, currency);
  return barChart({
    title: "MRR Movements, Latest Month",
    source: { name: "Stripe subscriptions" },
    data: bars.map((b) => ({ Movement: b.label, kind: b.label, amount: b.units })),
    x: "Movement",
    xDomain: bars.map((b) => b.label),
    y: "amount",
    series: "kind",
    seriesDomain: bars.map((b) => b.label),
    colors: MOVEMENT_COLORS,
    xLabel: null,
    yLabel: currency.toUpperCase(),
    formatValue: (v) => formatMoneyShort(fromMajorUnits(v, currency), currency),
    alt: mrrMovementAlt(m, currency),
    hoverTitles: false,
    width,
    height: 200,
    ...fit,
  });
}

function cohortAlt(rows: readonly CohortRow[]): string {
  const parts = rows.map((r) => `${r.label} ${r.values[0] ?? 0}%`);
  return `Share of each customer cohort still paying: ${parts.join(", ")}.`;
}

function cohortChartHeight(count: number): number {
  return Math.max(140, 64 + count * 22);
}

export function drawCohorts(rows: readonly CohortRow[], width: number, fit: ChartFit = {}): string {
  const yLabel = "Still paying (%)";
  return barChart({
    title: "Customer Cohorts Still Paying",
    source: { name: "Stripe subscriptions" },
    data: rows.map((r) => ({ Cohort: r.label, share: r.values[0] ?? 0 })),
    x: "Cohort",
    xDomain: rows.map((r) => r.label),
    y: "share",
    // Horizontal: a year of monthly cohort labels runs together under a vertical axis.
    orientation: "horizontal",
    xLabel: null,
    yLabel,
    colors: { [yLabel]: "var(--accent)" },
    formatValue: (v) => `${v}%`,
    alt: cohortAlt(rows),
    hoverTitles: false,
    width,
    height: cohortChartHeight(rows.length),
    ...fit,
  });
}
