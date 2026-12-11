// The brake's pure half: the panel renders these, and a .server import in a
// component would ship the server bundle to the browser. The pause_reason
// vocabulary lives here too: the brake and the single-merchant toggle
// (merchant-controls.server.ts) both write it, and brake.server.ts imports that
// module, so defining it there would close an import cycle.

/** The global brake paused this row. Release resumes exactly these. */
export const PAUSE_REASON_BRAKE = "brake";
/** A human paused this row one at a time. Release must never touch these. */
export const PAUSE_REASON_MANUAL = "manual";

/**
 * Every reason the app writes. A paused row carrying anything else is drift and
 * is surfaced by countStaleMarkers, because release keys on the exact 'brake'
 * string and would silently never touch such a row.
 */
export const KNOWN_PAUSE_REASONS = [PAUSE_REASON_BRAKE, PAUSE_REASON_MANUAL] as const;

export const BRAKE_CONFIRM_PHRASES = {
  engage: "PAUSE ALL",
  release: "RESUME ALL",
  "tick-disable": "STOP TICK",
  "tick-enable": "START TICK",
} as const;

export type BrakeIntent = keyof typeof BRAKE_CONFIRM_PHRASES;

export function isBrakeIntent(value: string): value is BrakeIntent {
  return value in BRAKE_CONFIRM_PHRASES;
}

/**
 * Whether the operator's typed confirmation matches the intent's phrase.
 *
 * Trimmed (a trailing space from a paste or an autocomplete should not read as
 * a refusal to confirm) but case-SENSITIVE and never partial: "pause all" and
 * "PAUSE" both fail.
 */
export function isConfirmPhraseValid(intent: BrakeIntent, typed: string): boolean {
  return typed.trim() === BRAKE_CONFIRM_PHRASES[intent];
}

/**
 * The phrase /admin/platform/crons requires before ENABLING a cron.
 *
 * Per-cron rather than one shared word, so a confirmation typed for one job can
 * never start another: enabling billing-monthly is at least as consequential as
 * enabling recovery-tick, and a generic "START CRON" would let a stale form or
 * a misread row start the wrong one.
 */
export function cronEnableConfirmPhrase(cronName: string): string {
  return `ENABLE ${cronName}`;
}

export function isCronEnableConfirmValid(cronName: string, typed: string): boolean {
  return typed.trim() === cronEnableConfirmPhrase(cronName);
}

function skippedClause(intendedCount: number, affectedCount: number, what: string): string {
  const skipped = intendedCount - affectedCount;
  if (skipped <= 0) return "";
  return ` ${skipped} account(s) ${what} by the time the write ran, so they were left exactly as they are.`;
}

export function engageResultMessage(result: {
  affectedCount: number;
  intendedCount: number;
}): string {
  if (result.intendedCount === 0) {
    return "Brake engaged. No accounts were eligible to pause (every account is demo, canceled, or already paused).";
  }
  return (
    `Brake engaged. Paused ${result.affectedCount} account(s).` +
    skippedClause(result.intendedCount, result.affectedCount, "were no longer eligible")
  );
}

export function releaseResultMessage(result: {
  affectedCount: number;
  intendedCount: number;
}): string {
  if (result.intendedCount === 0) return "Brake released. No brake-paused accounts to resume.";
  return (
    `Brake released. Resumed ${result.affectedCount} account(s). Accounts paused outside the brake were left paused.` +
    skippedClause(result.intendedCount, result.affectedCount, "were no longer held by the brake")
  );
}
