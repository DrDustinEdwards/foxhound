import type { Feature } from "~/lib/marketing/features-content";

import "capsomer/status.css";

// The step chip tells a card retry from an email by shape, a filled dot or an open ring, in the decline type's color (decline-mark.tsx). The product tag on a feature card is a Capsomer tag badge.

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
