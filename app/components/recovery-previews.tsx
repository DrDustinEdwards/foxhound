import { plural } from "@drdustinedwards/site-helpers/text";
import { Table } from "capsomer/react/table";
import { Pill } from "capsomer/react/status";
import "capsomer/step-indicator.css";

import { FailedPaymentsHead } from "~/components/recovery-dashboard-payments";
import { DeclineMark, declineKey } from "~/components/decline-mark";
import { ScheduleChart } from "~/components/schedule-chart";
import { CATEGORY_PILL_WORDS } from "~/lib/marketing/recovery-copy";
import { StepChip } from "~/components/tone-pills";
import { type DeclineCategory, RECOVERY_MATURITY_DAYS } from "~/lib/constants";
import { recoveryRateClassNameOrNull } from "~/lib/dashboard/recovery-rate";
import type { PreviewPaymentRow, RecoveryPreview } from "~/lib/marketing/recovery-preview";
import { DECLINE_CATEGORY_LABELS } from "~/lib/recovery/labels";
import { isRetryStep, RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";

// The three previews on /product/recovery: the schedules on one time axis (the home page's chart), the
// dashboard figures and revenue block, and the payments table. SequenceSteps is one category's steps,
// on /features and in the guide. The sequences are RECOVERY_SCHEDULES and every figure the demo seed
// (app/lib/marketing/recovery-preview.server.ts).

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
  className = "fh-text",
  sub,
}: {
  label: string;
  value: string;
  className?: string;
  sub?: string;
}) {
  return (
    <li>
      <p className="fh-mb-3 fh-tiny fh-medium fh-quiet">{label}</p>
      <p className={`fh-recprev-text-2 fh-mono fh-display fh-medium cap-num ${className}`}>
        {value}
      </p>
      {sub ? <p className="fh-mt-2 fh-tiny fh-quiet">{sub}</p> : null}
    </li>
  );
}

function RoiRows({ heading, rows }: { heading: string; rows: [string, string][] }) {
  return (
    <div>
      <h5 className="fh-mk-kicker-gap fh-tiny fh-medium fh-quiet fh-caps">{heading}</h5>
      <dl className="cap-stack" data-gap="3">
        {rows.map(([label, value], index) => (
          <div key={label} className="fh-recprev-row-2">
            <dt className="fh-small fh-soft">{label}</dt>
            <dd
              className={`fh-mono fh-body cap-num fh-text ${index === rows.length - 1 ? "fh-bold" : ""}`}
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

// The dashboard's own words and ink: the three figures as the app's stat cards say them, and the
// revenue block under the app's title with its labels (recovery-dashboard-panels.tsx).
export function DashboardPreview({ preview }: { preview: RecoveryPreview }) {
  const { dashboard, roi } = preview;
  const { thisMonth: month, allTime: all } = roi;
  return (
    <div className="fh-p-5-5">
      <ul className="fh-recprev-grid fh-product-figures" aria-label="Recovery figures">
        <Figure label="Recovered (30d)" value={dashboard.recovered30d} />
        <Figure label="Currently at risk" value={dashboard.atRisk} />
        <Figure
          label="Recovery rate"
          value={dashboard.ratePct === null ? "-" : `${dashboard.ratePct}%`}
          className={recoveryRateClassNameOrNull(dashboard.ratePct)}
          sub={dashboard.rateBand}
        />
      </ul>
      <h4 className="fh-mb-4 fh-small fh-medium fh-text">Foxhound-attributed revenue</h4>
      <div className="fh-recprev-grid-2">
        <div className="fh-recprev-block-5">
          <RoiRows
            heading="This month"
            rows={[
              ["Recovered", month.recovered],
              [
                `Foxhound fee (${roi.feePct}%, billed after ${RECOVERY_MATURITY_DAYS} days)`,
                month.fee,
              ],
              ["You keep", month.kept],
            ]}
          />
        </div>
        <div className="fh-recprev-block-6">
          <RoiRows
            heading="All time"
            rows={[
              ["Total recovered", all.recovered],
              ["Total fees", all.fee],
              ["Net to you", all.kept],
            ]}
          />
        </div>
      </div>
    </div>
  );
}

/** A payment's status as Capsomer's status badge: the tab word, its glyph and tone. */
function StatusPill({ row }: { row: PreviewPaymentRow }) {
  if (row.status === "recovered") return <Pill tone="ok">{row.statusLabel}</Pill>;
  if (row.status === "failed_unrecovered") return <Pill tone="crit">{row.statusLabel}</Pill>;
  if (row.status === "cancelled") return <Pill tone="nodata">{row.statusLabel}</Pill>;
  // Active and Stripe retrying: a sequence is running.
  return (
    <Pill tone="info" running>
      {row.statusLabel}
    </Pill>
  );
}

function FailureCount({ row }: { row: PreviewPaymentRow }) {
  return row.failureCount > 1 ? <Pill variant="secondary">{row.failureCount}x failure</Pill> : null;
}

const HEADING_ID = "recovery-preview-payments";

export function PaymentsPreview({ preview }: { preview: RecoveryPreview }) {
  const { totalCount, activeCount, rows } = preview.payments;
  return (
    <div>
      <section>
        <header className="fh-product-payments-head">
          <h4 id={HEADING_ID} className="fh-small fh-medium fh-text">
            Failed payments
          </h4>
          <span className="fh-tiny fh-quiet">
            {totalCount} total · {activeCount} active
          </span>
        </header>
        <div>
          <ul className="fh-recprev-list-2">
            {rows.map((row) => (
              <li key={row.id} className="fh-recprev-item">
                <div className="fh-mk-card-top">
                  <div className="cap-grow">
                    <div className="fh-truncate fh-small fh-medium fh-text">{row.customer}</div>
                    {row.email ? (
                      <div className="fh-truncate fh-tiny fh-quiet">{row.email}</div>
                    ) : null}
                  </div>
                  <span className="fh-nowrap fh-mono fh-small">{row.amount}</span>
                </div>
                <div className="cap-cluster" data-gap="3">
                  <DeclineMark category={row.category}>
                    {CATEGORY_PILL_WORDS[declineKey(row.category)]}
                  </DeclineMark>
                  <StatusPill row={row} />
                </div>
              </li>
            ))}
          </ul>
          <div className="fh-recprev-block-7">
            <Table caption="Failed payments" captionHidden labelledBy={HEADING_ID} reflow>
              <FailedPaymentsHead />
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <th scope="row">
                      <div className="cap-cluster" data-gap="3">
                        <span className="fh-small fh-medium fh-text">{row.customer}</span>
                        <FailureCount row={row} />
                      </div>
                      {row.email ? (
                        <div className="fh-mt-1 fh-tiny fh-regular fh-quiet">{row.email}</div>
                      ) : null}
                      {row.plan ? (
                        <div className="fh-mt-1 fh-tiny fh-regular fh-quiet">{row.plan}</div>
                      ) : null}
                    </th>
                    <td data-label="Amount" className="fh-nowrap">
                      <span className="fh-mono fh-small">{row.amount}</span>
                    </td>
                    <td data-label="Decline">
                      <DeclineMark category={row.category}>
                        {CATEGORY_PILL_WORDS[declineKey(row.category)]}
                      </DeclineMark>
                      {row.declineCode ? (
                        <div className="fh-mt-2 fh-mono fh-tiny fh-quiet">{row.declineCode}</div>
                      ) : null}
                    </td>
                    <td data-label="Steps">
                      <span
                        className={`fh-mono fh-tiny ${row.stepsDone > 0 ? "fh-text" : "fh-quiet"}`}
                      >
                        {row.stepsDone}/{row.stepsTotal}
                      </span>
                      {row.nextStep ? (
                        <div className="fh-mt-1 fh-tiny fh-quiet">Next: {row.nextStep}</div>
                      ) : null}
                    </td>
                    <td data-label="Status">
                      <StatusPill row={row} />
                    </td>
                    <td data-label="Detected" className="fh-nowrap">
                      <div className="fh-tiny fh-quiet">{row.detectedAgo}</div>
                      <div className="fh-mt-1 fh-tiny fh-quiet">{row.detectedDate}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        </div>
      </section>
    </div>
  );
}
