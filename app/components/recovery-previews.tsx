import { plural } from "@drdustinedwards/site-helpers/text";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import { Table } from "capsomer/react/table";
import "capsomer/step-indicator.css";

import {
  FailedPaymentMarks,
  FailedPaymentRows,
  FailedPaymentsHead,
  failedPaymentsCount,
} from "~/components/recovery-dashboard-payments";
import { ScheduleChart } from "~/components/schedule-chart";
import { StepChip } from "~/components/tone-pills";
import type { DeclineCategory } from "~/lib/constants";
import { primaryStats, roiColumns } from "~/lib/dashboard/recovery-dashboard";
import type { RecoveryPreview } from "~/lib/marketing/recovery-preview";
import { customerLine } from "~/lib/recovery/payment-kind";
import { DECLINE_CATEGORY_LABELS } from "~/lib/recovery/labels";
import { isRetryStep, RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";

// The three previews on /product/recovery: the schedules on one time axis (the home page's chart), the
// dashboard figures and revenue block, and the payments table. SequenceSteps is one category's steps,
// on /features and in the guide. The sequences are RECOVERY_SCHEDULES. Every figure, label and table row is
// the demo account's, read and worded by the dashboard's own code (app/lib/marketing/recovery-preview.server.ts).

/** Step timing words: "4 hr" under a day, "Day N" from a day on. */
export function timingLabel(offsetHours: number): string {
  if (offsetHours < 24) return `${offsetHours} hr`;
  return `Day ${Math.round(offsetHours / 24)}`;
}

export function SequenceSteps({ category }: { category: DeclineCategory }) {
  const steps = RECOVERY_SCHEDULES[category];
  const label = DECLINE_CATEGORY_LABELS[category];
  const count = plural(steps.length, "step");
  return (
    <div className="cap-panel">
      <div className="cap-panel-body">
        <div>
          <div className="fh-recprev-block fh-tiny fh-medium fh-quiet fh-caps-wide">
            {label}: {count}
          </div>
          <div className="cap-steps fh-recprev-block-2" data-variant="inline">
            <ol
              aria-label={`${label} sequence, ${count}`}
              className="cap-steps-list"
              data-decline={category}
            >
              {steps.map((step) => (
                <li key={step.stepType} className="cap-step">
                  <StepChip
                    retry={isRetryStep(step.stepType)}
                    timing={timingLabel(step.offsetHours)}
                  />
                </li>
              ))}
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The schedules on one time axis, the home page's chart, with the preview's padding. */
export function CategorySequencePreview() {
  return (
    <div className="fh-p-5-5">
      <ScheduleChart />
    </div>
  );
}

/** One dashboard figure as the app shows it: its label, the figure in ink, and a line under it. */
function Figure({
  label,
  value,
  valueClassName = "fh-text",
  sub,
}: {
  label: string;
  value: string;
  valueClassName?: string;
  sub?: string;
}) {
  return (
    <li>
      <p className="fh-mb-3 fh-tiny fh-medium fh-quiet">{label}</p>
      <p className={`fh-recprev-text-2 fh-mono fh-display fh-medium cap-num ${valueClassName}`}>
        {value}
      </p>
      {sub ? <p className="fh-mt-2 fh-tiny fh-quiet">{sub}</p> : null}
    </li>
  );
}

// The dashboard's three stat cards and its revenue block, on the dashboard's own words and figures
// (primaryStats and roiColumns, as recovery-dashboard-panels.tsx draws them).
export function DashboardPreview({ preview }: { preview: RecoveryPreview }) {
  const [month, all] = roiColumns(preview.roi, preview.w.currency);
  return (
    <div className="fh-p-5-5">
      <ul className="fh-recprev-grid fh-product-figures" aria-label="Recovery figures">
        {primaryStats(preview.w).map((stat) => (
          <Figure key={stat.label} {...stat} />
        ))}
      </ul>
      <h4 className="fh-mb-4 fh-small fh-medium fh-text">Foxhound-attributed revenue</h4>
      <div className="fh-recprev-grid-2">
        {[month, all].map(({ heading, lines }, column) => (
          <div key={heading} className={column === 0 ? "fh-recprev-block-5" : "fh-recprev-block-6"}>
            <h5 className="fh-mk-kicker-gap fh-tiny fh-medium fh-quiet fh-caps">{heading}</h5>
            <dl className="cap-stack" data-gap="3">
              {lines.map(({ label, value }, index) => (
                <div key={label} className="fh-recprev-row-2">
                  <dt className="fh-small fh-soft">{label}</dt>
                  <dd
                    className={`fh-mono fh-body cap-num fh-text ${index === lines.length - 1 ? "fh-bold" : ""}`}
                  >
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </div>
  );
}

const HEADING_ID = "recovery-preview-payments";

// The dashboard's failed-payments table: its count line, its rows (FailedPaymentRows, without the View column, which leads
// into the app) and, at phone width, a list with the same marks.
export function PaymentsPreview({ preview }: { preview: RecoveryPreview }) {
  const { steps, nowMs } = preview;
  // The first four payments: the frame shows whole rows, never a row cut by its edge.
  const w = { ...preview.w, recentPayments: preview.w.recentPayments.slice(0, 4) };
  return (
    <section>
      <header className="fh-product-payments-head">
        <h4 id={HEADING_ID} className="fh-small fh-medium fh-text">
          Failed payments
        </h4>
        <span className="fh-tiny fh-quiet">{failedPaymentsCount(w)}</span>
      </header>
      <ul className="fh-recprev-list-2">
        {w.recentPayments.map((p) => (
          <li key={p.id} className="fh-recprev-item">
            <div className="fh-mk-card-top">
              <div className="cap-grow">
                <div className="fh-truncate fh-small fh-medium fh-text">
                  {customerLine(p.customerName, p.customerEmail)}
                </div>
              </div>
              <span className="fh-nowrap fh-mono fh-small">
                {formatMoney(p.amountCents, p.currency)}
              </span>
            </div>
            <FailedPaymentMarks p={p} held={Boolean(steps[p.id]?.heldNote)} />
          </li>
        ))}
      </ul>
      <div className="fh-recprev-block-7">
        <Table caption="Failed payments" captionHidden labelledBy={HEADING_ID} reflow>
          <FailedPaymentsHead />
          <FailedPaymentRows w={w} steps={steps} nowMs={nowMs} />
        </Table>
      </div>
    </section>
  );
}
