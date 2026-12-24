import type { ReactNode } from "react";

import type { DeclineCategory } from "~/lib/constants";
import { DECLINE_CATEGORY_LABELS } from "~/lib/recovery/labels";

// The decline type's mark: a disc in the type's color with its letter, then its word, so color is never the only cue. The same mark stands wherever a decline type is named (tables, the breakdown, sequences, the code library, the email generator). Its own file, apart from the marketing pills, so an app route loads no marketing copy with it.

const LETTER: Record<DeclineCategory, string> = {
  soft: "S",
  network: "N",
  expired: "E",
  fraud: "F",
  revoked: "R",
  unknown: "U",
};

export function declineKey(category: string): DeclineCategory {
  return category in LETTER ? (category as DeclineCategory) : "unknown";
}

export function DeclineMark({ category, children }: { category: string; children?: ReactNode }) {
  const key = declineKey(category);
  return (
    <span className="fh-decline" data-decline={key}>
      <b aria-hidden="true">{LETTER[key]}</b>
      {children ?? DECLINE_CATEGORY_LABELS[key]}
    </span>
  );
}

/** A dispute's mark, the decline marks' sibling: a D on a disc in the text color, then its words. */
export function DisputeMark({ children }: { children: ReactNode }) {
  return (
    <span className="fh-decline" data-decline="dispute">
      <b aria-hidden="true">D</b>
      {children}
    </span>
  );
}
