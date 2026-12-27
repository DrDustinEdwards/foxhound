export type RecoveryRateTone = "red" | "caution" | "green";

export const RECOVERY_RATE_RED_MAX = 20;
export const RECOVERY_RATE_CAUTION_MAX = 35;

export function recoveryRateTone(pct: number): RecoveryRateTone {
  if (pct <= RECOVERY_RATE_RED_MAX) return "red";
  if (pct <= RECOVERY_RATE_CAUTION_MAX) return "caution";
  return "green";
}

const TONE_CLASS_NAME: Record<RecoveryRateTone, string> = {
  red: "fh-error",
  caution: "fh-brand",
  green: "fh-success",
};

const STATUS_TONE = { green: "ok", caution: "warn", red: "crit" } as const;

/** As a Capsomer status tone. */
export function recoveryRateStatusTone(pct: number): "crit" | "warn" | "ok" {
  return STATUS_TONE[recoveryRateTone(pct)];
}

export function recoveryRateClassName(pct: number): string {
  return TONE_CLASS_NAME[recoveryRateTone(pct)];
}

export function recoveryRateBand(pct: number | null): string {
  if (pct === null) return "No failures yet";
  const tone = recoveryRateTone(pct);
  if (tone === "green") return "Above target";
  if (tone === "caution") return "Near target";
  return "Below target";
}

/** A no-history account renders subtle, not alarming red. */
export function recoveryRateClassNameOrNull(pct: number | null): string {
  return pct === null ? "fh-quiet" : recoveryRateClassName(pct);
}
