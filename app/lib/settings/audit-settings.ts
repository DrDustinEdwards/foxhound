/** Audit settings: the lookback period and the monthly-digest opt-in. */

export const LOOKBACK_OPTIONS = [30, 60, 90, 180] as const;
export type LookbackOption = (typeof LOOKBACK_OPTIONS)[number];

const LOOKBACK_DEFAULT: LookbackOption = 90;

/** Clamp any stored or submitted value onto the option set. */
export function normalizeLookback(value: unknown): LookbackOption {
  const n = typeof value === "string" ? Number.parseInt(value, 10) : value;
  return (LOOKBACK_OPTIONS as readonly unknown[]).includes(n)
    ? (n as LookbackOption)
    : LOOKBACK_DEFAULT;
}

/** How the stored columns render. */
export function readAuditSettings(row: {
  auditLookbackDays: number | null;
  auditAutoRun: boolean | null;
}): { lookbackDays: LookbackOption; autoRun: boolean } {
  return {
    lookbackDays: normalizeLookback(row.auditLookbackDays),
    autoRun: isDigestEnabled(row.auditAutoRun),
  };
}

/** The monthly-digest opt-in: TRUE only when explicitly true. NULL and false are both off. */
export function isDigestEnabled(auditAutoRun: boolean | null | undefined): boolean {
  return auditAutoRun === true;
}
