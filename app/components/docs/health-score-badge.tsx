import "capsomer/status.css";

import { healthScoreBand, METER_TONE } from "~/lib/intelligence/health-band";

// The band comes from the engine's healthScoreBand (checked by test/marketing-features-derivation.test.ts).
const BAND_WORD: Record<ReturnType<typeof healthScoreBand>, string> = {
  at_risk: "at risk",
  watch: "watch",
  healthy: "healthy",
};

export function HealthScoreBadge({ score }: { score: number }) {
  const band = healthScoreBand(score);
  return (
    // The score in mono on the band's tint, edged in its color, with no glyph; the band's word is for screen readers.
    <span
      className="cap-pill fh-pill-word fh-mono fh-tiny"
      data-variant="tag"
      data-tone={METER_TONE[band]}
    >
      {score}
      <span className="cap-sr-only">, {BAND_WORD[band]}</span>
    </span>
  );
}
