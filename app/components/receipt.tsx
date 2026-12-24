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
  value: string;
  good?: boolean;
}

export function Receipt({
  title,
  reference,
  track,
  rows,
  totals,
  note,
  ...rest
}: {
  /** The head: a decline's mark, or a name. */
  title: ReactNode;
  /** A code or an id, in mono at the head's end. */
  reference?: ReactNode;
  /** The schedule row, when the receipt is a failed payment's. */
  track?: ReactNode;
  rows: ReceiptRow[];
  totals?: ReceiptTotal[];
  note?: ReactNode;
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
      <ol role="list" className="fh-receipt-steps">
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
      {totals ? (
        <dl className="fh-receipt-totals">
          {totals.map((total) => (
            <div key={total.label}>
              <dt>{total.label}</dt>
              <dd className={total.good ? "fh-success" : undefined}>{total.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {note ? <p className="fh-receipt-note fh-mono fh-caption fh-soft">{note}</p> : null}
    </div>
  );
}
