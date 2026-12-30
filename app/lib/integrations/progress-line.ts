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

/** The dark theme's colors for each decline type (marketing-looks.css), and the brand's for a dispute. */
const LINE_COLORS: Record<DeclineCategory | "dispute", string> = {
  soft: "#6c93ef",
  network: "#a78bfa",
  expired: "#f97316",
  fraud: "#ef4444",
  revoked: "#e879a8",
  unknown: "#a8a49e",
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
const STOP = /^([repwl])(\d{1,3}[hd]|Failed|Opened|Submitted|Decided|Won|Lost)$/i;
const MAX_STOPS = 12;

export function linePath(kind: LineKind, stops: Stop[]): string {
  const written = stops
    .slice(-MAX_STOPS)
    .map(({ mark, reached, label }) => {
      const letter = LETTERS[mark];
      return `${reached ? letter.toUpperCase() : letter}${label}`;
    })
    .join("-");
  return `/line/${kind}/${written}.png`;
}

/** The line an address names, or null for one linePath never wrote. */
export function readLine(kind: string, file: string): { kind: LineKind; stops: Stop[] } | null {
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

export const LINE_WIDTH = 1200;
export const LINE_HEIGHT = 240;

const GROUND = "#111210";
const TEXT = "#f0ede8";
const TEXT_DIM = "#a8a49e";
const LINE = "#4a4a45";
const GREEN = "#22c55e";
const MARGIN = 90;
const Y = 85;

/** The picture as the share-card renderer's HTML: the drawing is one SVG, and the labels are text over it. */
export function lineHtml(kind: LineKind, stops: Stop[]): string {
  const color = LINE_COLORS[kind];
  const gap = (LINE_WIDTH - 2 * MARGIN) / (stops.length - 1);
  const x = (index: number) => Math.round(MARGIN + index * gap);
  const at = stops.map((stop) => stop.reached).lastIndexOf(true);
  // A line that ended unpaid stops short of its end.
  const lit = stops.map((stop) => stop.reached && stop.mark !== "lost").lastIndexOf(true);
  const track = (to: number, stroke: string) =>
    `<path d="M${x(0)} ${Y}H${x(to)}" stroke="${stroke}" stroke-width="12"/>`;
  const drawn = stops.map(({ mark, reached }, index) => {
    const won = mark === "won";
    const tone = won ? GREEN : reached && mark !== "lost" ? color : LINE;
    const radius = won ? 34 : 24;
    const filled = won || mark === "retry" || mark === "point";
    return [
      `<circle cx="${x(index)}" cy="${Y}" r="${radius + 8}" fill="${GROUND}"/>`,
      `<circle cx="${x(index)}" cy="${Y}" r="${radius - 5}" stroke="${tone}" stroke-width="10" fill="${filled ? tone : GROUND}"/>`,
      won
        ? `<path d="M${x(index) - 14} ${Y + 1}l10 10l19 -20" fill="none" stroke="${GROUND}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>`
        : "",
    ].join("");
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${LINE_WIDTH}" height="${LINE_HEIGHT}" viewBox="0 0 ${LINE_WIDTH} ${LINE_HEIGHT}">${track(stops.length - 1, LINE)}${lit > 0 ? track(lit, color) : ""}${drawn.join("")}</svg>`;
  const labels = stops.map(
    ({ label }, index) =>
      `<div style="display:flex;position:absolute;left:${x(index) - 120}px;top:155px;width:240px;justify-content:center;font-size:32px;color:${index === at ? TEXT : TEXT_DIM};">${label}</div>`,
  );
  return `<div style="display:flex;position:relative;width:${LINE_WIDTH}px;height:${LINE_HEIGHT}px;background-color:${GROUND};font-family:'DM Mono';"><img src="data:image/svg+xml;base64,${btoa(svg)}" width="${LINE_WIDTH}" height="${LINE_HEIGHT}" style="position:absolute;left:0;top:0;"/>${labels.join("")}</div>`;
}
