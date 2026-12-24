// An island (devkit ./islands): the home page's board (components/payment-board.tsx) played from the hour the six
// payments fail to the hour the last is settled, a tile flipping only where its character changes. The server drew the
// last frame, which is what stays under reduced motion. It also carries the page's two picks that need a script: a board
// row chooses its decline type without moving the page, and a stop on the schedule chart says what it is in words.

interface Props {
  clock: string[];
  rows: { text: string[]; state: string[] }[];
  totals: string[][];
}

const FRAME_MS = 1400;
const FLIP_MS = 160;
const SETTLE_MS = 800;
const GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789$.";

export default function start(el: HTMLElement, props: Props): void {
  const flaps = [...el.querySelectorAll<HTMLElement>("[data-flap]")];
  const states = [...el.querySelectorAll<HTMLElement>(".fh-pboard-state")];
  const replay = el.querySelector<HTMLButtonElement>("[data-board-replay]");
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const timers = new Set<number>();
  const later = (run: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timers.delete(id);
      run();
    }, ms);
    timers.add(id);
  };

  // A tile turns through a few random glyphs and lands on its character, each tile a beat after the one before it.
  const write = (flap: HTMLElement, text: string) => {
    const tiles = [...flap.children] as HTMLElement[];
    const line =
      flap.dataset.flap === "end" ? text.padStart(tiles.length) : text.padEnd(tiles.length);
    tiles.forEach((tile, i) => {
      const to = line[i] ?? " ";
      if (tile.textContent === to) return;
      let turns = 2 + Math.floor(Math.random() * 3);
      const turn = () => {
        tile.removeAttribute("data-flip");
        // Reading the width restarts the turn's animation.
        tile.getBoundingClientRect();
        tile.setAttribute("data-flip", "");
        later(() => {
          tile.textContent =
            turns > 0 ? (GLYPHS[Math.floor(Math.random() * GLYPHS.length)] ?? to) : to;
        }, FLIP_MS / 2);
        if (turns-- > 0) later(turn, FLIP_MS);
      };
      later(turn, i * 26);
    });
  };

  const frame = (n: number) => {
    const [clock, ...rest] = flaps;
    if (clock) write(clock, props.clock[n] ?? "");
    props.rows.forEach((row, i) => {
      const flap = rest[i];
      if (flap) write(flap, row.text[n] ?? "");
      const state = states[i];
      const word = row.state[n] ?? "";
      // The word changes as the row's tiles land, not ahead of them.
      if (state && state.textContent !== word)
        later(
          () => {
            state.textContent = word;
            state.dataset.state = word.toLowerCase();
          },
          n === 0 ? 0 : SETTLE_MS,
        );
    });
    (props.totals[n] ?? []).forEach((total, i) => {
      const flap = rest[props.rows.length + i];
      if (flap) write(flap, total);
    });
  };

  const play = () => {
    for (const id of timers) clearTimeout(id);
    timers.clear();
    let n = 0;
    const next = () => {
      frame(n);
      if (++n < props.clock.length) later(next, FRAME_MS);
    };
    next();
  };

  if (!still) {
    if (replay) {
      replay.hidden = false;
      replay.addEventListener("click", play);
    }
    play();
  }

  // A board row picks its decline type for the chart and the email below, and the page stays where it is: the label
  // alone would move focus, and the view with it, down to the picker.
  el.addEventListener("click", (event) => {
    const label = (event.target as Element).closest("label[for]");
    if (!label) return;
    const radio = document.getElementById(label.getAttribute("for") ?? "");
    if (!(radio instanceof HTMLInputElement)) return;
    event.preventDefault();
    radio.checked = true;
    radio.dispatchEvent(new Event("change", { bubbles: true }));
    el.dataset.picked = "";
  });

  // On the schedule chart, a stop says what it is under the chart, for a finger that cannot hover, and a row brings
  // the email it chose into view.
  const page = el.closest(".fh-cap") ?? document;
  const tip = page.querySelector<HTMLElement>("[data-sched-tip]");
  page.addEventListener("click", (event) => {
    const target = event.target as Element;
    const stop = target.closest<HTMLElement>("[data-tip]");
    if (stop && tip) {
      tip.textContent = stop.dataset.tip ?? "";
      return;
    }
    if (target.closest(".fh-sched-row label"))
      document
        .getElementById("email")
        ?.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
  });
}
