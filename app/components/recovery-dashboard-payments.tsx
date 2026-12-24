import { Table } from "capsomer/react/table";
import { relative, toMs, formatDate } from "capsomer/behavior/time";
import { Link } from "capsomer/react/link";
import { Empty } from "capsomer/react/empty";
import { Panel } from "capsomer/react/panel";
import { Row } from "capsomer/react/row-list";
import { Pill } from "capsomer/react/status";
import type { FailedPaymentRow } from "~/lib/recovery/queries.server";
import { declineLabel, type PaymentStepSummary } from "~/lib/dashboard/recovery-dashboard";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import { priorFailureCount } from "~/lib/recovery/prior-failures";
import { customerLine, kindLine } from "~/lib/recovery/payment-kind";
import { PaymentSubLines } from "./payment-sub-lines";
import { FailedPaymentStatusPill } from "./failed-payment-status-pill";
import { DeclineMark } from "~/components/decline-mark";

/** The failed-payments table's column heads, shared with the /product/recovery preview; `withActions` adds the visually hidden row-actions column. */
export function FailedPaymentsHead({ withActions = false }: { withActions?: boolean }) {
  return (
    <thead>
      <tr>
        {["Customer", "Amount", "Decline", "Steps", "Status", "Detected"].map((label) => (
          <th key={label} scope="col">
            {label}
          </th>
        ))}
        {withActions ? (
          <th scope="col">
            <span className="cap-sr-only">Actions</span>
          </th>
        ) : null}
      </tr>
    </thead>
  );
}

/** The columns of a failed payment the table reads, and so all the /product/recovery preview sends to the browser. */
export type FailedPaymentCells = Pick<
  FailedPaymentRow,
  | "id"
  | "stripeCustomerId"
  | "customerName"
  | "customerEmail"
  | "kind"
  | "stripePaymentLinkId"
  | "planName"
  | "amountCents"
  | "currency"
  | "declineCategory"
  | "declineCode"
  | "status"
  | "detectedAt"
>;

/** What the failed-payments table reads: the dashboard window's rows and counts, the Steps column and the clock. */
export interface FailedPaymentsProps {
  w: {
    totalFailedCount: number;
    activePaymentsCount: number;
    recentPayments: FailedPaymentCells[];
    previousFailureCounts: Record<string, number>;
  };
  steps: Record<string, PaymentStepSummary>;
  nowMs: number;
}

/** The line beside the table's title. "total" is the range's failures; "active" is every payment in recovery now, not the eight rows on show. */
export function failedPaymentsCount(w: FailedPaymentsProps["w"]): string {
  return `${w.totalFailedCount} total · ${w.activePaymentsCount} active`;
}

/** A payment's decline type and status, as the phone list shows them under the customer. */
export function FailedPaymentMarks({ p, held }: { p: FailedPaymentCells; held: boolean }) {
  return (
    <span className="cap-cluster" data-gap="3">
      <DeclineMark category={p.declineCategory}>{declineLabel(p.declineCategory)}</DeclineMark>
      <FailedPaymentStatusPill status={p.status} held={held} />
    </span>
  );
}

/** The table's body, shared with the /product/recovery preview, which leaves out the View column (`withActions`). */
export function FailedPaymentRows({
  w,
  steps,
  nowMs,
  withActions = false,
}: FailedPaymentsProps & { withActions?: boolean }) {
  return (
    <tbody>
      {w.recentPayments.map((p) => {
        const prior = priorFailureCount(w.previousFailureCounts[p.stripeCustomerId]);
        const s = steps[p.id] ?? { completed: 0, total: 0, next: null };
        const who = customerLine(p.customerName, p.customerEmail);
        return (
          <tr key={p.id}>
            <th scope="row">
              <span className="cap-cluster" data-gap="3">
                <span className="fh-medium fh-text">{who}</span>
                {prior > 0 ? <Pill tone="warn">{prior + 1}x failure</Pill> : null}
              </span>
              <PaymentSubLines payment={{ ...p, kindLine: kindLine(p) }} />
            </th>
            <td data-label="Amount" className="fh-nowrap fh-mono">
              {formatMoney(p.amountCents, p.currency)}
            </td>
            <td data-label="Decline">
              <DeclineMark category={p.declineCategory}>
                {declineLabel(p.declineCategory)}
              </DeclineMark>
              {p.declineCode ? (
                <span className="fh-line fh-mono fh-tiny fh-quiet">{p.declineCode}</span>
              ) : null}
            </td>
            <td data-label="Steps">
              <span className={`fh-mono fh-tiny ${s.completed > 0 ? "fh-text" : "fh-quiet"}`}>
                {s.completed}/{s.total}
              </span>
              {s.next ? <span className="fh-line fh-tiny fh-quiet">Next: {s.next}</span> : null}
              {s.heldNote ? <span className="fh-line fh-tiny fh-quiet">{s.heldNote}</span> : null}
            </td>
            <td data-label="Status">
              <FailedPaymentStatusPill status={p.status} held={Boolean(s.heldNote)} />
            </td>
            <td data-label="Detected" className="fh-nowrap fh-tiny fh-quiet">
              <span className="fh-line">
                {relative(toMs(p.detectedAt), nowMs, "UTC", { granularity: "day" })}
              </span>
              <span className="fh-line">{formatDate(p.detectedAt, { style: "medium" })}</span>
            </td>
            {withActions ? (
              <td data-label="Actions">
                <Link
                  to={`/recovery/payments/${p.id}`}
                  aria-label={`View payment from ${who}`}
                  className="fh-nowrap fh-tiny fh-brand"
                >
                  View
                </Link>
              </td>
            ) : null}
          </tr>
        );
      })}
    </tbody>
  );
}

export function PaymentsTable({ w, steps, nowMs }: FailedPaymentsProps) {
  const payments = w.recentPayments;
  return (
    <Panel
      title="Failed payments"
      flush
      actions={
        <span className="fh-recpanel-legend fh-small">
          <span className="fh-quiet">{failedPaymentsCount(w)}</span>
          <Link to="/recovery/payments" className="fh-brand">
            View all
          </Link>
        </span>
      }
    >
      {payments.length === 0 ? (
        <Empty kind="nothing-yet" title="No failed payments yet" flush />
      ) : (
        <>
          <ul className="fh-phone-list cap-rows" role="list">
            {payments.map((p) => {
              const who = customerLine(p.customerName, p.customerEmail);
              return (
                <Row
                  variant="outline"
                  key={p.id}
                  title={who}
                  detail={<FailedPaymentMarks p={p} held={Boolean(steps[p.id]?.heldNote)} />}
                  meta={
                    <span className="fh-mono fh-small fh-text">
                      {formatMoney(p.amountCents, p.currency)}
                    </span>
                  }
                  actions={
                    <Link
                      to={`/recovery/payments/${p.id}`}
                      aria-label={`View payment from ${who}`}
                      className="fh-tiny fh-brand"
                    >
                      View
                    </Link>
                  }
                />
              );
            })}
          </ul>

          <div className="fh-wide-list">
            <Table caption="Failed payments" captionHidden reflow="medium">
              <FailedPaymentsHead withActions />
              <FailedPaymentRows w={w} steps={steps} nowMs={nowMs} withActions />
            </Table>
          </div>
        </>
      )}
    </Panel>
  );
}
