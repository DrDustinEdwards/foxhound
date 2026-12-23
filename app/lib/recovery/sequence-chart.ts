import { barChart } from "enarratio/lite/bar";
import { EMAIL_ENGAGEMENT_WINDOW_DAYS } from "~/lib/constants";

import type { StepPerformancePoint } from "./sequence-performance";

// Pure, so the route draws and the tests read the same rows.

/** Beside the chart's title. Foxhound credits an email step only through
 *  findAttributionSignals (attribution.ts): a click not flagged as suspect,
 *  before the payment and inside the engagement window. */
export const STEP_PERFORMANCE_NOTE = `Recovery counts a payment only when the customer clicked the email's link within ${EMAIL_ENGAGEMENT_WINDOW_DAYS} days before paying. Clicks flagged as automated do not count.`;

const STEP_PERFORMANCE_SERIES = ["Open rate", "Click rate", "Recovery rate"] as const;

interface StepPerformanceRow {
  Step: string;
  series: (typeof STEP_PERFORMANCE_SERIES)[number];
  rate: number;
}

function stepPerformanceRows(chart: readonly StepPerformancePoint[]): StepPerformanceRow[] {
  return chart.flatMap((c) => [
    { Step: c.label, series: "Open rate" as const, rate: c.openRatePct },
    { Step: c.label, series: "Click rate" as const, rate: c.clickRatePct },
    {
      Step: c.label,
      series: "Recovery rate" as const,
      rate: c.recoveryRatePct,
    },
  ]);
}

/** Every step with its three rates and its sends, for a reader who cannot see the bars. */
function stepPerformanceAlt(chart: readonly StepPerformancePoint[]): string {
  const parts = chart.map(
    (c) =>
      `${c.label} ${c.openRatePct}% opened, ${c.clickRatePct}% clicked, ${c.recoveryRatePct}% recovered (${c.sent} sent)`,
  );
  return `Open, click and recovery rate for each recovery email step: ${parts.join("; ")}.`;
}

/** The step performance chart at a width: Open, Click and Recovery rate per step, grouped.
 *  Bars run sideways so every step keeps its name at any width, and the height follows the
 *  number of steps, not the frame's shape (so it takes no ChartFit). */
export function drawStepPerformance(chart: readonly StepPerformancePoint[], width: number): string {
  return barChart({
    title: "Step performance",
    data: stepPerformanceRows(chart),
    x: "Step",
    xDomain: chart.map((c) => c.label),
    y: "rate",
    series: "series",
    layout: "grouped",
    orientation: "horizontal",
    seriesDomain: STEP_PERFORMANCE_SERIES,
    colors: {
      "Open rate": "var(--green)",
      "Click rate": "var(--blue)",
      "Recovery rate": "var(--muted)",
    },
    xLabel: null,
    yLabel: "Rate (%)",
    formatValue: (v) => `${v}%`,
    alt: stepPerformanceAlt(chart),
    hoverTitles: false,
    width,
    height: 64 + chart.length * 48,
  });
}
