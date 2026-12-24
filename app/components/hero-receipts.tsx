import { DeclineMark, DisputeMark } from "~/components/decline-mark";
import { Receipt } from "~/components/receipt";
import { ScheduleTrack } from "~/components/schedule-chart";
import { DECLINE_CATEGORY_LABELS } from "~/lib/recovery/labels";
import {
  DISPUTE_SAMPLE,
  RECEIPT_SAMPLES,
  type ReceiptSample,
} from "~/lib/marketing/receipt-samples";

// The home page's receipts: a sample payment for each decline type, one shown at a time. The picker is six radios drawn as the types' discs, so it works on a page that sends no script; the stylesheet shows the receipt of the checked one (board.css).

function PaymentReceipt({ sample }: { sample: ReceiptSample }) {
  return (
    <Receipt
      data-decline={sample.category}
      title={<DeclineMark category={sample.category} />}
      reference={sample.code}
      track={<ScheduleTrack category={sample.category} wonAtHours={sample.wonAtHours} />}
      rows={sample.steps}
      totals={[
        { label: "Recovered", value: sample.recovered, good: sample.wonAtHours !== null },
        { label: "Fee", value: sample.fee },
        { label: "You keep", value: sample.keep },
      ]}
      note={sample.note}
    />
  );
}

/** The Recovery page's receipt: the first sample, a soft decline. */
export function RecoverySampleReceipt() {
  const sample = RECEIPT_SAMPLES[0];
  return sample ? <PaymentReceipt sample={sample} /> : null;
}

/** The Disputes page's receipt: a sample dispute from the day it opens to the bank's decision. */
export function DisputeSampleReceipt() {
  return (
    <Receipt
      title={<DisputeMark>Sample dispute</DisputeMark>}
      reference={DISPUTE_SAMPLE.reason}
      rows={DISPUTE_SAMPLE.rows}
      totals={[
        { label: "Won", value: DISPUTE_SAMPLE.won, good: true },
        { label: "Fee", value: DISPUTE_SAMPLE.fee },
        { label: "You keep", value: DISPUTE_SAMPLE.keep },
      ]}
      note={DISPUTE_SAMPLE.note}
    />
  );
}

export function HeroReceipts() {
  return (
    <div className="fh-pick-set">
      <p className="fh-copy fh-soft" id="fh-pick-label">
        A sample payment for each kind of decline. Pick one.
      </p>
      <div className="fh-pick" role="radiogroup" aria-labelledby="fh-pick-label">
        {RECEIPT_SAMPLES.map(({ category }, i) => (
          <label key={category} data-decline={category} title={DECLINE_CATEGORY_LABELS[category]}>
            <input
              type="radio"
              name="receipt"
              value={category}
              defaultChecked={i === 0}
              className="cap-sr-only"
            />
            <DeclineMark category={category}>{""}</DeclineMark>
            <span className="cap-sr-only">{DECLINE_CATEGORY_LABELS[category]}</span>
          </label>
        ))}
      </div>
      {RECEIPT_SAMPLES.map((sample) => (
        <div key={sample.category} data-receipt={sample.category}>
          <PaymentReceipt sample={sample} />
          {sample.wonAtHours === null ? null : (
            <p className="fh-receipt-base fh-mono fh-caption">
              <span>Stripe&apos;s own retry recovers it</span>
              <span>Fee $0.00</span>
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
