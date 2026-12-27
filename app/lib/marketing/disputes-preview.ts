import type { DeadlineUrgency } from "~/lib/disputes/labels";
import type { Tone } from "~/lib/recovery/labels";

// Apart from the .server builder so no client module imports it. Plain values: it crosses the loader as JSON.

export interface PreviewDisputeRow {
  id: string;
  customer: string;
  email: string | null;
  amount: string;
  reason: string;
  stateLabel: string;
  stateTone: Tone;
  resolved: boolean;
  deadlineDays: number | null;
  deadlineUrgency: DeadlineUrgency;
  deadlineDate: string;
  triage: { recommendation: "fight" | "accept"; confidence: number | null } | null;
}

export interface DisputesPreview {
  asOf: string;
  stats: {
    openCount: number;
    atStake: string;
    submittedByFoxhound: number;
    feesOwed: string;
    winRate: string;
    winRateSubtext: string;
  };
  dashboard: PreviewDisputeRow[];
  /** The first rows of the same list. */
  table: PreviewDisputeRow[];
}
