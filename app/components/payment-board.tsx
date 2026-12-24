import { DeclineMark } from "~/components/decline-mark";
import { RECOVERY_FEE_BPS } from "~/lib/constants";
import { boardStateWord, paymentBoard } from "~/lib/marketing/payment-board";

import "~/board.css";
import "~/payment-board.css";

// The home page's board: six sample failed payments and what Foxhound does with each, on split-flap tiles. The page is
// drawn at the last frame, so it reads whole with no script and under reduced motion; the payment-board island plays the
// frames from the first. The tiles are hidden from a screen reader, which hears each row in words.

const BOARD = paymentBoard();
const LAST = BOARD.clock.length - 1;

/** One line of tiles, a character each, padded to the line's width. `end` pads on the left, for money. */
function Flap({ text, width, end }: { text: string; width: number; end?: boolean }) {
  const line = end ? text.padStart(width) : text.padEnd(width);
  return (
    <span className="fh-flap" data-flap={end ? "end" : ""} aria-hidden="true">
      {line.split("").map((char, i) => (
        <b key={i}>{char}</b>
      ))}
    </span>
  );
}

const TOTAL_LABELS = ["Recovered", `Fee ${RECOVERY_FEE_BPS / 100}%`, "You keep"];

export function PaymentBoard() {
  const totals = BOARD.totals[LAST] ?? ["", "", ""];
  return (
    <div
      className="fh-board fh-pboard"
      data-island="payment-board"
      data-props={JSON.stringify({
        clock: BOARD.clock,
        rows: BOARD.rows.map((r) => ({ text: r.text, state: r.state.map(boardStateWord) })),
        totals: BOARD.totals,
      })}
    >
      <p className="fh-pboard-top">
        <span>Six failed payments</span>
        <span>
          After <Flap text={BOARD.clock[LAST] ?? ""} width={BOARD.width.clock} />
          <span className="cap-sr-only">{(BOARD.clock[LAST] ?? "").toLowerCase()}</span>
        </span>
      </p>
      <ul role="list" className="fh-pboard-rows">
        {BOARD.rows.map((row) => {
          const state = row.state[LAST] ?? "failed";
          return (
            <li key={row.category} data-decline={row.category}>
              <label htmlFor={`fh-d-${row.category}`}>
                <DeclineMark category={row.category} />
              </label>
              <Flap text={row.text[LAST] ?? ""} width={BOARD.width.row} />
              <span className="cap-sr-only">{row.spoken}:</span>
              <span className="fh-pboard-state" data-state={state}>
                {boardStateWord(state)}
              </span>
            </li>
          );
        })}
      </ul>
      <dl className="fh-pboard-totals">
        {TOTAL_LABELS.map((label, i) => (
          <div key={label} data-good={i === 0 ? "" : undefined}>
            <dt>{label}</dt>
            <dd>
              <Flap text={totals[i] ?? ""} width={BOARD.width.total} end />
              <span className="cap-sr-only">{totals[i]}</span>
            </dd>
          </div>
        ))}
      </dl>
      <div className="fh-pboard-foot">
        <p className="fh-caption fh-soft">
          Sample payments. Suspected fraud gets emails only, never a card retry.
        </p>
        <button type="button" data-board-replay hidden>
          Play again
        </button>
      </div>
    </div>
  );
}
