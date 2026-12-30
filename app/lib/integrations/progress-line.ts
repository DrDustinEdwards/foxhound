import type { DeclineCategory } from "~/lib/constants";

// The home page's route line (components/route-lines.tsx) as a picture a chat can show. Its address says everything it
// draws and nothing about the customer, so each state is its own address and can be kept forever.

type StopMark = "retry" | "email" | "point" | "won" | "lost";

export interface Stop {
  mark: StopMark;
  /** Whether the line has reached it. */
  reached: boolean;
  label: string;
}

/** The dark theme's colors for each decline type (marketing-looks.css), and the brand's for a dispute. The gray of an
 *  unknown one would read as a stop not reached yet, so it is the text color here. */
const LINE_COLORS: Record<DeclineCategory | "dispute", string> = {
  soft: "#6c93ef",
  network: "#a78bfa",
  expired: "#f97316",
  fraud: "#ef4444",
  revoked: "#e879a8",
  unknown: "#f0ede8",
  dispute: "#f0b429",
};
export type LineKind = keyof typeof LINE_COLORS;

const LETTERS: Record<StopMark, string> = {
  retry: "r",
  email: "e",
  point: "p",
  won: "w",
  lost: "l",
};
const MARKS = Object.fromEntries(
  Object.entries(LETTERS).map(([mark, letter]) => [letter, mark]),
) as Record<string, StopMark>;

/** A stop is a letter, capital once reached, then its label: "R4h". */
const STOP = /^([repwl])(\d{1,3}[mhd]|Failed|Opened|Submitted|Decided|Won|Lost)$/i;
const MAX_STOPS = 12;

/** Goes up when the drawing changes: a picture is kept for a year under its address. */
export const LINE_DRAWING = "?v=2";

export function linePath(kind: LineKind, stops: Stop[]): string {
  // Where the line starts stays, however many steps there were.
  const written = [...stops.slice(0, 1), ...stops.slice(1).slice(1 - MAX_STOPS)]
    .map(({ mark, reached, label }) => {
      const letter = LETTERS[mark];
      return `${reached ? letter.toUpperCase() : letter}${label}`;
    })
    .join("-");
  return `/line/${kind}/${written}.png${LINE_DRAWING}`;
}

/** The line an address names, or null for one linePath never wrote. */
export function readLinePath(kind: string, file: string): { kind: LineKind; stops: Stop[] } | null {
  if (!Object.hasOwn(LINE_COLORS, kind) || !file.endsWith(".png")) return null;
  const written = file.slice(0, -".png".length).split("-");
  if (written.length < 2 || written.length > MAX_STOPS) return null;
  const stops: Stop[] = [];
  for (const each of written) {
    const [, letter, label] = STOP.exec(each) ?? [];
    const mark = MARKS[letter?.toLowerCase() ?? ""];
    if (!mark || !letter || !label) return null;
    stops.push({ mark, reached: letter === letter.toUpperCase(), label });
  }
  return { kind: kind as LineKind, stops };
}

/** Read at a quarter of this on a phone or in a helpdesk's side panel. */
export const LINE_WIDTH = 1280;
/** A payment's line has a key under it: a dot is a card retry, a ring an email. A dispute's stops are named. */
export const lineHeight = (kind: LineKind) => (kind === "dispute" ? 290 : 370);

const GROUND = "#111210";
const TEXT = "#f0ede8";
const TEXT_DIM = "#a8a49e";
const LINE = "#4a4a45";
const GREEN = "#22c55e";
const Y = 100;
const LABEL_PX = 44;

/** The home page's key, in the gray of a step to come. */
const KEY_Y = 312;
const key = (left: number, label: string, fill: string) => ({
  mark: `<circle cx="${left + 13}" cy="${KEY_Y}" r="10" stroke="${LINE}" stroke-width="6" fill="${fill}"/>`,
  label: `<div style="display:flex;position:absolute;left:${left + 44}px;top:${KEY_Y - 24}px;font-size:38px;color:${TEXT_DIM};">${label}</div>`,
});
const KEYS = [key(378, "Card retry", LINE), key(748, "Email", GROUND)];

/** The picture as the share-card renderer's HTML: the drawing is one SVG, and the labels are text over it. */
export function lineHtml(kind: LineKind, stops: Stop[]): string {
  const color = LINE_COLORS[kind];
  const height = lineHeight(kind);
  // A dispute's end labels are whole words, so its line stands further in.
  const margin = kind === "dispute" ? 150 : 110;
  const keys = kind === "dispute" ? [] : KEYS;
  // "Failed" is wider than an hour or a day, so the stop after it stands further off.
  const first = kind === "dispute" ? 1 : 1.25;
  const gap = (LINE_WIDTH - 2 * margin) / (stops.length - 2 + first);
  const x = (index: number) => Math.round(margin + (index && first + index - 1) * gap);
  const at = stops.map((stop) => stop.reached).lastIndexOf(true);
  // A line that ended unpaid stops short of its end.
  const lit = stops.map((stop) => stop.reached && stop.mark !== "lost").lastIndexOf(true);
  const track = (to: number, stroke: string) =>
    `<path d="M${x(0)} ${Y}H${x(to)}" stroke="${stroke}" stroke-width="14"/>`;
  const drawn = stops.map(({ mark, reached }, index) => {
    const won = mark === "won";
    const tone = won ? GREEN : reached && mark !== "lost" ? color : LINE;
    const radius = won ? 44 : 32;
    const filled = won || mark === "retry" || mark === "point";
    return [
      `<circle cx="${x(index)}" cy="${Y}" r="${radius + 8}" fill="${GROUND}"/>`,
      `<circle cx="${x(index)}" cy="${Y}" r="${radius - 6}" stroke="${tone}" stroke-width="12" fill="${filled ? tone : GROUND}"/>`,
      won
        ? `<path d="M${x(index) - 18} ${Y + 1}l13 13l24 -26" fill="none" stroke="${GROUND}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`
        : "",
    ].join("");
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${LINE_WIDTH}" height="${height}" viewBox="0 0 ${LINE_WIDTH} ${height}">${track(stops.length - 1, LINE)}${lit > 0 ? track(lit, color) : ""}${[...drawn, ...keys.map(({ mark }) => mark)].join("")}</svg>`;
  // More stops than a schedule has: a card changed on the way.
  const size = Math.min(LABEL_PX, Math.floor(gap / 3));
  const labels = stops.map(
    ({ label }, index) =>
      `<div style="display:flex;position:absolute;left:${x(index) - 120}px;top:180px;width:240px;justify-content:center;font-size:${size}px;color:${index === at ? TEXT : TEXT_DIM};">${label}</div>`,
  );
  return `<div style="display:flex;position:relative;width:${LINE_WIDTH}px;height:${height}px;background-color:${GROUND};font-family:'DM Mono';"><img src="data:image/svg+xml;base64,${btoa(svg)}" width="${LINE_WIDTH}" height="${height}" style="position:absolute;left:0;top:0;"/>${[...labels, ...keys.map(({ label }) => label)].join("")}</div>`;
}
