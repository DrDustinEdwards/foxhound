import type { ReactNode } from "react";

import type { DeclineCategory } from "~/lib/constants";
import type { Feature } from "~/lib/marketing/features-content";
import { CATEGORY_PILL_WORDS } from "~/lib/marketing/recovery-copy";

import "capsomer/status.css";

// The decline type's mark: a disc in the type's color with its letter, then its word, so color is never the only cue. The same mark stands wherever a decline type is named (tables, the breakdown, sequences, the code library, the email generator). The step chip tells a card retry from an email by shape: a filled dot or an open ring. The product tag on a feature card stays a Capsomer tag badge.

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
      {children ?? CATEGORY_PILL_WORDS[key]}
    </span>
  );
}

export function StepChip({ retry, timing }: { retry: boolean; timing: string }) {
  return (
    <span className="fh-step-chip fh-tiny fh-medium">
      <i data-step={retry ? "retry" : "email"} aria-hidden="true" />
      {retry ? "Retry" : "Email"}
      <span className="fh-mono fh-source fh-regular">{timing}</span>
    </span>
  );
}

const AMBER = "amber";

// Audit and Platform are the tag's quiet label: no tint, a hairline edge.
export function ProductTag({ product }: { product: Feature["product"] }) {
  const tone = product === "Disputes" ? "info" : product === "Intelligence" ? "ok" : undefined;
  return (
    <span
      className="cap-keep cap-pill fh-pill-word fh-mono fh-source"
      data-variant="tag"
      data-tone={tone}
      data-family={product === "Recovery" ? AMBER : undefined}
    >
      {product}
    </span>
  );
}
