import type { ReactNode } from "react";

import "~/board.css";

// The receipt: one payment or dispute from its start to who keeps what, drawn on a board. The home page, the product pages and the app's payment and dispute pages all draw it, so a merchant meets the same object before and after they sign up.

export interface ReceiptRow {
  when: string;
  what: ReactNode;
  outcome?: ReactNode;
  good?: boolean;
}

export interface ReceiptTotal {
  label: string;
  value: ReactNode;
  /** A line under the figure. */
  sub?: ReactNode;
  good?: boolean;
  /** Something to act on or a loss, in red. */
  bad?: boolean;
}

export function Receipt({
  title,
  reference,
  track,
  rows,
  totals,
  note,
  dates,
  ...rest
}: {
  /** The head: a decline's mark, or a name. */
  title: ReactNode;
  /** A code or an id, in mono at the head's end. */
  reference?: ReactNode;
  /** The schedule row, when the receipt is a failed payment's. */
  track?: ReactNode;
  rows?: ReceiptRow[];
  totals?: ReceiptTotal[];
  note?: ReactNode;
  /** The rows' times are whole dates, so their column is wider. */
  dates?: boolean;
  "data-receipt"?: string;
  "data-decline"?: string;
}) {
  return (
    <div className="fh-board fh-receipt" {...rest}>
      <div className="fh-receipt-head">
        <span className="fh-semibold">{title}</span>
        {reference ? <span className="fh-mono fh-caption fh-soft">{reference}</span> : null}
      </div>
      {track ? <div className="fh-receipt-track">{track}</div> : null}
      {rows ? (
        <ol role="list" className="fh-receipt-steps" data-dates={dates ? "" : undefined}>
          {rows.map((row, i) => (
            <li key={i}>
              <span className="fh-mono fh-caption fh-soft">{row.when}</span>
              <span className="fh-copy">{row.what}</span>
              {row.outcome ? (
                <span
                  className={`fh-mono fh-caption ${row.good ? "fh-semibold fh-success" : "fh-soft"}`}
                >
                  {row.outcome}
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
      {totals ? (
        <dl className="fh-receipt-totals">
          {totals.map((total) => (
            <div key={total.label}>
              <dt>{total.label}</dt>
              <dd className={total.good ? "fh-success" : total.bad ? "fh-error" : undefined}>
                {total.value}
              </dd>
              {total.sub ? <dd className="fh-receipt-sub">{total.sub}</dd> : null}
            </div>
          ))}
        </dl>
      ) : null}
      {note ? <p className="fh-receipt-note fh-mono fh-caption fh-soft">{note}</p> : null}
    </div>
  );
}

export interface TrackCell {
  /** The type's line runs through this cell. */
  line: boolean;
  step?: "retry" | "email";
  /** The step that recovered the payment. */
  won?: boolean;
  /** A step the payment never reached. */
  after?: boolean;
  /** The step an example payment was recovered at, ringed on a chart that shows every step. */
  ring?: boolean;
  /** The step in words, shown when it is pointed at or tapped. */
  tip?: string;
}

/** A row of steps on a line in the decline type's color. Hidden from a screen reader; the caller says the steps in words. */
export function StepTrack({ category, cells }: { category: string; cells: TrackCell[] }) {
  const first = cells.findIndex((c) => c.line);
  const last = cells.map((c) => c.line).lastIndexOf(true);
  return (
    <span className="fh-sched-track" data-decline={category} aria-hidden="true">
      {cells.map((cell, i) => (
        <span
          key={i}
          data-seg={!cell.line ? undefined : i === first ? "start" : i === last ? "end" : "thru"}
          data-won={cell.won ? "" : undefined}
          data-after={cell.after ? "" : undefined}
        >
          {cell.step ? (
            <i data-step={cell.step} data-ring={cell.ring ? "" : undefined} data-tip={cell.tip} />
          ) : null}
        </span>
      ))}
    </span>
  );
}
