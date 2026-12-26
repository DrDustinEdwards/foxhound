import { barChart } from "enarratio/lite/bar";
import { formatShortMonth } from "~/lib/dates";
import type { ChartFit } from "capsomer/react/chart-frame";

interface ExpiringMonth {
  label: string;
  count: number;
}

const PEAK = "Most cards expiring";
const OTHER = "Cards expiring";

export function expiringCardsMonths(expiresByMonth: Record<string, number>): ExpiringMonth[] {
  return Object.entries(expiresByMonth)
    .filter(([, count]) => count > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, 4)
    .map(([ym, count]) => {
      const [y, m] = ym.split("-");
      return { label: formatShortMonth(Date.UTC(Number(y), Number(m) - 1, 1)), count };
    });
}

/** The chart's text equivalent (capsid/conventions-web.md rule 8). */
function expiringCardsAlt(months: readonly ExpiringMonth[]): string {
  return `Cards expiring by month: ${months.map((m) => `${m.label} ${m.count}`).join(", ")}.`;
}

export function drawExpiringCardsTimeline(
  months: readonly ExpiringMonth[],
  width: number,
  fit: ChartFit = {},
): string {
  const max = Math.max(...months.map((m) => m.count));
  // Equal months have no peak to mark.
  const peaked = months.some((m) => m.count !== max);
  const series = peaked ? [PEAK, OTHER] : [OTHER];
  return barChart({
    title: "Cards expiring by month",
    data: months.map((m) => ({
      month: m.label,
      kind: peaked && m.count === max ? PEAK : OTHER,
      count: m.count,
    })),
    x: "month",
    xDomain: months.map((m) => m.label),
    y: "count",
    series: "kind",
    seriesDomain: series,
    // Only the series in the chart get a color: Enarratio refuses a color for a
    // series that is not there, which is every equal-months chart.
    colors: Object.fromEntries(series.map((s) => [s, s === PEAK ? "var(--red)" : "var(--accent)"])),
    xLabel: null,
    yLabel: null,
    formatValue: (v) => String(v),
    wholeNumbers: true,
    filterBy: "x",
    alt: expiringCardsAlt(months),
    hoverTitles: false,
    width,
    height: 120,
    ...fit,
  });
}
