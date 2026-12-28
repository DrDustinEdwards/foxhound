import { Table } from "capsomer/react/table";
import { frameHtml } from "capsomer/behavior/chart-frame";
import { Pill } from "capsomer/react/status";
import { StripePanel } from "~/components/home-parts";

import "~/components/charts.css";
import { StaticStatTile, StatTiles } from "capsomer/react/stat-tile";
import "capsomer/stat-tile.css";
import { drawPlans } from "~/lib/intelligence/dashboard-charts";
import { METER_TONE, type HealthScoreBand } from "~/lib/intelligence/health-band";
import type { IntelligencePreview } from "~/lib/marketing/intelligence-preview";
import { markup } from "capsomer/behavior/trusted-html";
import "capsomer/table.css";
import "capsomer/status.css";

// Figures and rows are the demo seed read through Foxhound's own Intelligence code. The page does not
// hydrate, so the chart is drawn on the server wide and narrow; islands/charts.ts swaps in the narrow one
// under 30rem so a phone keeps 12px text.

const BAND_LABEL: Record<HealthScoreBand, string> = {
  at_risk: "At risk",
  watch: "Watch",
  healthy: "Healthy",
};

function CardLabel({ children }: { children: React.ReactNode }) {
  return <p className="fh-mk-kicker fh-tiny fh-medium fh-quiet">{children}</p>;
}

/** A phone drawing, no wider than the panel at 320 px: a wider one scales down, which shrinks its text and moves the page. */
const NARROW_WIDTH = 196;

/** The plans chart in Capsomer's server frame, with its narrow drawing as Enarratio's redraw spec. */
function planFrame(draw: (width: number) => string): string {
  const narrow = draw(NARROW_WIDTH);
  const start = narrow.indexOf('<div class="enarratio-frame');
  const end = narrow.indexOf("</svg></div>", start) + "</svg></div>".length;
  // The highest and lowest value line is for screen readers only.
  const wide = draw(480).replace('"enarratio-summary"', '"enarratio-visually-hidden"');
  return frameHtml(wide, {
    gridlines: "none",
    ...(start >= 0 && end > start ? { redraw: { narrow: narrow.slice(start, end) } } : {}),
  });
}

export function DashboardPreview({ preview }: { preview: IntelligencePreview }) {
  const { dashboard } = preview;
  const draw = (width: number) =>
    // No source line: the page says the figures are a sample account's.
    drawPlans(dashboard.plans, dashboard.currency, width, {}, null);
  const chart = dashboard.plans.length > 0 ? planFrame(draw) : "";
  return (
    <div className="fh-intelprev-col">
      <div className="fh-intelprev-block fh-tiles-preview">
        <StatTiles layout="grid" label="MRR figures">
          <StaticStatTile label="MRR" tone="accent" figure={dashboard.mrr} />
          <StaticStatTile
            label="Day-over-day"
            tone={
              dashboard.dayOverDaySign > 0
                ? "ok"
                : dashboard.dayOverDaySign < 0
                  ? "crit"
                  : undefined
            }
            figure={dashboard.dayOverDay}
          />
          <StaticStatTile label="Active customers" figure={dashboard.activeCustomers} />
          <StaticStatTile label="New MRR (MTD)" tone="ok" figure={dashboard.newMrrMtd} />
        </StatTiles>
      </div>
      {dashboard.plans.length > 0 ? (
        <div className="cap-panel">
          <div className="cap-panel-body">
            <div data-island="charts" dangerouslySetInnerHTML={markup(chart)} />
          </div>
        </div>
      ) : null}
      <div className="cap-panel">
        <div className="cap-panel-body">
          <div>
            <CardLabel>{dashboard.narrativeMonth} Narrative</CardLabel>
            <p className="fh-small fh-relaxed fh-soft">{dashboard.narrative}</p>
          </div>
        </div>
      </div>
    </div>
  );
}

export function CustomerTablePreview({ preview }: { preview: IntelligencePreview }) {
  return (
    <div className="fh-p-5-5">
      <Table caption="Customers by health score, lowest first" captionHidden reflow>
        <thead>
          <tr>
            <th scope="col">Customer</th>
            <th scope="col">Plan</th>
            <th scope="col">Health</th>
            <th scope="col">MRR</th>
          </tr>
        </thead>
        <tbody>
          {preview.customers.map((row) => (
            <tr key={row.id}>
              <th scope="row">
                <span className="fh-small fh-regular fh-text">{row.name}</span>
              </th>
              <td data-label="Plan">
                {/* Not Capsomer's Pill, which adds a status glyph to any toned pill; a plan is not a status. */}
                <span
                  className="cap-pill"
                  data-tone={row.planTone ?? undefined}
                  data-variant="outline"
                >
                  {row.planLabel}
                </span>
              </td>
              <td data-label="Health">
                <Pill tone={METER_TONE[row.band]}>{row.healthScore}</Pill>
              </td>
              <td data-label="MRR" className="fh-nowrap">
                <span className="fh-mono fh-small fh-text">{row.mrr}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}

export function ChurnBandsPreview({
  preview,
  caption = "Sample data",
}: {
  preview: IntelligencePreview;
  caption?: string;
}) {
  return (
    <StripePanel title="Foxhound Intelligence" caption={caption}>
      <ul className="fh-intelprev-bands" aria-label="Customers and MRR by health band">
        {preview.bands.map((b) => (
          <li key={b.band}>
            <Pill tone={METER_TONE[b.band]}>{BAND_LABEL[b.band]}</Pill>
            <span className="fh-mono fh-medium cap-num fh-text">{b.customerCount}</span>
            <span className="fh-mono fh-small fh-soft">{b.mrr}/mo</span>
          </li>
        ))}
      </ul>
    </StripePanel>
  );
}
