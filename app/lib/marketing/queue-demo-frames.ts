// The home hero's recovery queue (components/recovery-queue-demo.tsx) as data: its frames and the classes each state draws with. Shared
// with the queue-demo island (islands/queue-demo.ts), which plays the same frames on a page that does not hydrate. The island is
// bundled on its own, so the one import is Prelum's dependency-free ./text.
import { formatCount } from "@drdustinedwards/site-helpers/text";

export type Status = "failed" | "running" | "recovered";
type StepState = "done" | "active" | "pending";

interface Payment {
  name: string;
  amount: string;
}

export const PAYMENTS: Payment[] = [
  { name: "Customer A", amount: "$349" },
  { name: "Customer B", amount: "$129" },
  { name: "Customer C", amount: "$599" },
];

export const STEPS = ["E1", "R1", "E2", "R2", "E3", "R3", "E4"];

const IDLE_METAS = [
  "insufficient_funds, step 1 of 4",
  "expired_card, step 2 of 4",
  "do_not_honor, step 1 of 4",
];

interface Frame {
  statuses: Status[];
  metas: string[];
  done: number;
  activeSequence: number;
  recovered: number;
  rate: string;
  active: number;
  holdMs: number;
}

// The whole animation as data: reduced-motion is then "render the last frame" and the loop is a single timer, not a cancellable async walk.
export const FRAMES: Frame[] = [
  {
    statuses: ["failed", "failed", "failed"],
    metas: IDLE_METAS,
    done: 0,
    activeSequence: 0,
    recovered: 0,
    rate: "0%",
    active: 3,
    holdMs: 1200,
  },
  {
    statuses: ["failed", "failed", "failed"],
    metas: ["Email 1 sent, awaiting retry", IDLE_METAS[1], IDLE_METAS[2]],
    done: 0,
    activeSequence: 0,
    recovered: 0,
    rate: "0%",
    active: 3,
    holdMs: 1400,
  },
  {
    statuses: ["failed", "failed", "failed"],
    metas: ["Email 1 sent, awaiting retry", IDLE_METAS[1], IDLE_METAS[2]],
    done: 1,
    activeSequence: 0,
    recovered: 0,
    rate: "0%",
    active: 3,
    holdMs: 1000,
  },
  {
    statuses: ["running", "failed", "failed"],
    metas: ["Retry charging", IDLE_METAS[1], IDLE_METAS[2]],
    done: 2,
    activeSequence: 0,
    recovered: 0,
    rate: "0%",
    active: 3,
    holdMs: 1200,
  },
  {
    statuses: ["recovered", "failed", "failed"],
    metas: ["Recovered on day 3", IDLE_METAS[1], IDLE_METAS[2]],
    done: 3,
    activeSequence: 0,
    recovered: 349,
    rate: "33%",
    active: 2,
    holdMs: 1800,
  },
  {
    statuses: ["recovered", "running", "failed"],
    metas: ["Recovered on day 3", "Retry charging", IDLE_METAS[2]],
    done: 2,
    activeSequence: 1,
    recovered: 349,
    rate: "33%",
    active: 2,
    holdMs: 1400,
  },
  {
    statuses: ["recovered", "recovered", "failed"],
    metas: ["Recovered on day 3", "Recovered on day 7", IDLE_METAS[2]],
    done: 4,
    activeSequence: 1,
    recovered: 478,
    rate: "67%",
    active: 1,
    holdMs: 4200,
  },
];

export const FINAL_FRAME = FRAMES.length - 1;

export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function stepStateAt(index: number, done: number, settled: boolean): StepState {
  if (index < done) return "done";
  if (index === done && !settled) return "active";
  return "pending";
}

const STATUS_ICON_CLASS: Record<Status, string> = {
  failed: "fh-queue-icon-failed",
  running: "fh-queue-icon-running",
  recovered: "fh-queue-icon-recovered",
};

const AMOUNT_CLASS: Record<Status, string> = {
  failed: "fh-quiet",
  running: "fh-brand",
  recovered: "fh-green",
};

const STEP_CLASS: Record<StepState, string> = {
  done: "fh-queue-step-done",
  active: "fh-queue-step-active",
  pending: "fh-queue-step-pending",
};

export function rowClass(status: Status): string {
  return status === "recovered" ? "fh-queue-row fh-queue-row-done" : "fh-queue-row";
}

export function iconClass(status: Status): string {
  return `fh-queue-icon ${STATUS_ICON_CLASS[status]}`;
}

export function amountClass(status: Status): string {
  return `fh-queue-amount fh-mono fh-small fh-medium ${AMOUNT_CLASS[status]}`;
}

/** A step's classes in a frame. Once the shown payment is recovered its sequence has stopped, so no step is the active one. */
export function stepClass(index: number, frame: Frame): string {
  const settled = frame.statuses[frame.activeSequence] === "recovered";
  return `fh-queue-step fh-mono fh-tiny ${STEP_CLASS[stepStateAt(index, frame.done, settled)]}`;
}

export function statValueClass(tone?: string): string {
  return `fh-queue-stat fh-mono fh-small fh-medium ${tone ?? "fh-text"}`;
}

export function recoveredText(recovered: number): string {
  return `$${formatCount(recovered)}`;
}

export function recoveredTone(recovered: number): string {
  return recovered > 0 ? "fh-green" : "fh-text";
}
