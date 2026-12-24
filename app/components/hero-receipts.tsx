import { DeclineMark, DisputeMark } from "~/components/decline-mark";
import { Receipt } from "~/components/receipt";
import { ScheduleTrack } from "~/components/schedule-chart";
import {
  DISPUTE_SAMPLE,
  RECEIPT_SAMPLES,
  type ReceiptSample,
} from "~/lib/marketing/receipt-samples";

// The product pages' sample receipts: Recovery's soft decline and Disputes' sample dispute.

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
