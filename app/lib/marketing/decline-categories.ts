import type { DeclineCategory } from "~/lib/constants";
import { RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";
import { listText } from "capsomer/behavior/hooks";

// Decline-category count and names for marketing copy, derived from the engine, so a new category cannot leave
// pages claiming the old count and fails to compile until it has a word.

/** Short because they appear mid-sentence (DECLINE_CATEGORY_LABELS in recovery/labels.ts serves the app). */
const MARKETING_CATEGORY_WORDS: Record<DeclineCategory, string> = {
  soft: "soft declines",
  network: "network errors",
  expired: "expired cards",
  fraud: "suspected fraud",
  revoked: "revoked authorizations",
  unknown: "declines nothing has mapped",
};

const COUNT_WORDS: Record<number, string> = {
  1: "One",
  2: "Two",
  3: "Three",
  4: "Four",
  5: "Five",
  6: "Six",
  7: "Seven",
  8: "Eight",
};

export function countWord(n: number): string {
  return COUNT_WORDS[n] ?? String(n);
}

export const DECLINE_CATEGORY_COUNT = Object.keys(RECOVERY_SCHEDULES).length;

/** The last step of the longest schedule, read, not typed. */
export const RECOVERY_SEQUENCE_DAYS = Math.round(
  Math.max(
    ...Object.values(RECOVERY_SCHEDULES).flatMap((steps) => steps.map((s) => s.offsetHours)),
  ) / 24,
);

/** Two categories could share a schedule, so never assumed equal to the category count. */
export const DISTINCT_SEQUENCE_COUNT = new Set(
  Object.values(RECOVERY_SCHEDULES).map((steps) => JSON.stringify(steps)),
).size;

export const DECLINE_CATEGORY_COUNT_WORD = countWord(DECLINE_CATEGORY_COUNT);

export const DECLINE_CATEGORY_COUNT_WORD_LOWER = DECLINE_CATEGORY_COUNT_WORD.toLowerCase();

/** In the schedule's key order, so the sentence matches the dispatch table. */
const CATEGORY_WORDS = (Object.keys(RECOVERY_SCHEDULES) as DeclineCategory[]).map(
  (key) => MARKETING_CATEGORY_WORDS[key],
);
export const DECLINE_CATEGORY_PHRASE = listText(CATEGORY_WORDS, "or");
