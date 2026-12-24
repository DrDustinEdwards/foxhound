import { RECOVERY_FEE_BPS, type DeclineCategory } from "~/lib/constants";
import { RECEIPT_SAMPLES, type ReceiptSample } from "~/lib/marketing/receipt-samples";

// The home page's board: the six sample payments (receipt-samples.ts) on one clock, from the hour they fail to the hour
// the last one is settled. Each frame is one hour a sample's schedule acts at; the page is drawn at the last frame, and
// the payment-board island (islands/payment-board.ts) plays the frames in order.

export type BoardState = "failed" | "working" | "paid" | "stopped";

interface BoardRow {
  category: DeclineCategory;
  /** What the row's tiles say at each frame: the amount, then the step. */
  text: string[];
  state: BoardState[];
  /** The row's last frame in words, for a screen reader. */
  spoken: string;
}

export interface PaymentBoardModel {
  /** The clock's words at each frame. */
  clock: string[];
  rows: BoardRow[];
  /** Recovered, fee and kept at each frame. */
  totals: [string, string, string][];
  /** How many tiles a row, the clock and a total hold. */
  width: { row: number; clock: number; total: number };
}

const STATE_WORD: Record<BoardState, string> = {
  failed: "Failed",
  working: "Working",
  paid: "Paid",
  stopped: "Stopped",
};

/** A board state as the board prints it. */
export const boardStateWord = (state: BoardState): string => STATE_WORD[state];

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const at = (hours: number) => (hours < 24 ? `${hours}H` : `DAY ${Math.round(hours / 24)}`);
const after = (hours: number) => {
  if (hours < 24) return `${hours}H`;
  const days = Math.round(hours / 24);
  return days === 1 ? "1 DAY" : `${days} DAYS`;
};
const AMOUNT_TILES = 5;

function rowAt(sample: ReceiptSample, hours: number): { step: string; state: BoardState } {
  const done = sample.run.filter((step) => step.hours <= hours);
  const last = done.at(-1);
  if (!last) return { step: "DECLINED", state: "failed" };
  const finished = done.length === sample.run.length;
  return {
    step: `${last.retry ? "RETRY" : "EMAIL"} ${at(last.hours)}`,
    state: !finished ? "working" : sample.wonAtHours === null ? "stopped" : "paid",
  };
}

export function paymentBoard(samples: ReceiptSample[] = RECEIPT_SAMPLES): PaymentBoardModel {
  const hours = [0, ...new Set(samples.flatMap((s) => s.run.map((step) => step.hours)))].sort(
    (a, b) => a - b,
  );
  const rows = samples.map((sample): BoardRow => {
    const frames = hours.map((h) => rowAt(sample, h));
    const amount = `$${sample.amountCents / 100}`;
    const end = frames.at(-1);
    return {
      category: sample.category,
      text: frames.map((f) => `${amount.padEnd(AMOUNT_TILES)}${f.step}`),
      state: frames.map((f) => f.state),
      spoken: `${amount}, ${(end?.step ?? "").toLowerCase()}`,
    };
  });
  const totals = hours.map((h): [string, string, string] => {
    const recovered = samples
      .filter((s) => s.wonAtHours !== null && s.wonAtHours <= h)
      .reduce((sum, s) => sum + s.recoveredCents, 0);
    const fee = Math.round((recovered * RECOVERY_FEE_BPS) / 10_000);
    return [usd(recovered), usd(fee), usd(recovered - fee)];
  });
  const clock = hours.map(after);
  const longest = (words: string[]) => Math.max(...words.map((w) => w.length));
  return {
    clock,
    rows,
    totals,
    width: {
      row: longest(rows.flatMap((r) => r.text)),
      clock: longest(clock),
      total: longest(totals.flat()),
    },
  };
}
