import { Table } from "capsomer/react/table";
import { Pill } from "capsomer/react/status";

import { StaticStatTile, StatTiles } from "capsomer/react/stat-tile";
import "capsomer/stat-tile.css";
import { deadlineClassName } from "~/lib/disputes/labels";
import type {
  DisputesPreview,
  PreviewDisputeRow,
  PreviewEvidence,
} from "~/lib/marketing/disputes-preview";
import { DisputeMark } from "~/components/decline-mark";
import "~/board.css";
import "capsomer/table.css";
import "capsomer/status.css";

// The previews on /product/disputes: the disputes dashboard (five stat cards and the table) and the
// dispute table. Every figure and row is the demo account's, read through
// Foxhound's own dispute code (app/lib/marketing/disputes-preview.server.ts), never a merchant's.
// The dashboard table has no Fee column: a "fee owed" cell would be untrue beside a Fees owed card
// that reads $0.00.

/** A dispute's status as Capsomer's badge: the dashboard's word
 *  (disputeListStatus), its tone's glyph and color. A status mid-review is
 *  neither a success nor a failure, so it is a plain label with no tone. */
function StatePill({ row }: { row: PreviewDisputeRow }) {
  if (row.stateTone === "success") return <Pill tone="ok">{row.stateLabel}</Pill>;
  if (row.stateTone === "failure") return <Pill tone="crit">{row.stateLabel}</Pill>;
  return <Pill variant="secondary">{row.stateLabel}</Pill>;
}

function TriagePill({ row }: { row: PreviewDisputeRow }) {
  if (!row.triage) return <span className="fh-small fh-quiet">-</span>;
  const fight = row.triage.recommendation === "fight";
  const text = (
    <>
      {fight ? "Fight" : "Accept"}{" "}
      {row.triage.confidence === null ? null : (
        <span className="fh-mono">{row.triage.confidence}%</span>
      )}
    </>
  );
  return fight ? <Pill tone="ok">{text}</Pill> : <Pill variant="secondary">{text}</Pill>;
}

/** The dashboard's five cards. */
function DisputeStatCards({ preview }: { preview: DisputesPreview }) {
  const { stats } = preview;
  return (
    <div className="fh-dispprev-block fh-tiles-preview fh-dispprev-tiles-5">
      <StatTiles layout="grid" label="Dispute figures">
        <StaticStatTile label="Open disputes" figure={stats.openCount} />
        <StaticStatTile label="At stake" figure={stats.atStake} />
        <StaticStatTile label="Submitted by Foxhound" figure={stats.submittedByFoxhound} />
        <StaticStatTile label="Fees owed" figure={stats.feesOwed} />
        <StaticStatTile label="Win rate" figure={stats.winRate} detail={stats.winRateSubtext} />
      </StatTiles>
    </div>
  );
}

function DeadlineDays({ row }: { row: PreviewDisputeRow }) {
  // The cell is empty once a dispute has closed.
  if (row.resolved || row.deadlineDays === null) return null;
  // A passed deadline reads 0d in the overdue color, never a negative count.
  return (
    <span className={`fh-mono fh-small ${deadlineClassName(row.deadlineUrgency)}`}>
      {Math.max(0, row.deadlineDays)}d
    </span>
  );
}

/** The reason; `phoneDrop` leaves it out of a phone's row (Capsomer's data-drop) where the row has more to say. */
function ReasonCell({ row, phoneDrop }: { row: PreviewDisputeRow; phoneDrop?: boolean }) {
  return (
    <td data-label="Reason" data-drop={phoneDrop ? "2" : undefined}>
      <span className="fh-small fh-soft">{row.reason}</span>
    </td>
  );
}

/** Block 1: the disputes dashboard, the five cards over the four newest disputes. */
export function DashboardPreview({ preview }: { preview: DisputesPreview }) {
  return (
    <div className="fh-p-5-5">
      <div className="fh-mb-7">
        <DisputeStatCards preview={preview} />
      </div>
      <Table caption="Disputes" captionHidden reflow className="fh-mk-blocks">
        <thead>
          <tr>
            <th scope="col">Customer</th>
            <th scope="col" className="fh-right">
              Amount
            </th>
            <th scope="col">Reason</th>
            <th scope="col">Foxhound status</th>
            <th scope="col">Deadline</th>
          </tr>
        </thead>
        <tbody>
          {preview.rows.slice(0, 4).map((row) => (
            <tr key={row.id}>
              <th scope="row">
                <div className="fh-small fh-regular fh-text">{row.customer}</div>
                {row.email ? <div className="fh-tiny fh-regular fh-quiet">{row.email}</div> : null}
              </th>
              <td data-label="Amount" className="fh-nowrap fh-right">
                <span className="fh-mono fh-small fh-text">{row.amount}</span>
              </td>
              <ReasonCell row={row} />
              <td data-label="Foxhound status">
                <StatePill row={row} />
              </td>
              <td data-label="Deadline">
                <DeadlineDays row={row} />
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}

/** Block 3: the dispute table, with the deadline as a date. */
export function DisputeTablePreview({ preview }: { preview: DisputesPreview }) {
  return (
    <div className="fh-p-5-5">
      <Table
        caption="Disputes and their evidence deadlines"
        captionHidden
        reflow
        className="fh-mk-blocks"
      >
        <thead>
          <tr>
            <th scope="col">Customer</th>
            <th scope="col">Amount</th>
            <th scope="col" data-drop="2">
              Reason
            </th>
            <th scope="col">Triage</th>
            <th scope="col">Status</th>
            <th scope="col">Deadline</th>
          </tr>
        </thead>
        <tbody>
          {preview.rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">
                <span className="fh-small fh-regular fh-text">{row.customer}</span>
              </th>
              <td data-label="Amount" className="fh-nowrap">
                <span className="fh-mono fh-small fh-text">{row.amount}</span>
              </td>
              <ReasonCell row={row} phoneDrop />
              <td data-label="Triage">
                <TriagePill row={row} />
              </td>
              <td data-label="Status">
                <StatePill row={row} />
              </td>
              <td data-label="Deadline" className="fh-nowrap">
                {/* A closed dispute's deadline is history: no band color. */}
                <span
                  className={`fh-mono fh-small ${
                    row.resolved ? "fh-quiet" : deadlineClassName(row.deadlineUrgency)
                  }`}
                >
                  {row.deadlineDate || "-"}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}

/** Block 3: one dispute's staged evidence, under the headings its page in the app uses. */
export function EvidencePreview({ evidence }: { evidence: PreviewEvidence }) {
  return (
    <div className="fh-board">
      <div className="fh-receipt-head">
        <span className="fh-semibold">
          <DisputeMark>{evidence.customer}</DisputeMark>
        </span>
        <span className="fh-mono fh-small">
          {evidence.amount} · {evidence.reason}
        </span>
      </div>
      <div className="fh-board-pad">
        <h4 className="fh-mb-4 fh-tiny fh-medium fh-quiet fh-caps">Staged evidence</h4>
        <dl className="fh-evidence-prev">
          {evidence.fields.map((f) => (
            <div key={f.label}>
              <dt className="fh-small fh-soft">{f.label}</dt>
              <dd className="fh-small fh-text">{f.text}</dd>
            </div>
          ))}
        </dl>
        <h4 className="fh-mb-3 fh-tiny fh-medium fh-quiet fh-caps">Evidence narrative</h4>
        <p className="fh-copy fh-relaxed fh-text">{evidence.narrative}</p>
      </div>
    </div>
  );
}
