import { plural } from "@drdustinedwards/site-helpers/text";
import { formatMoneyShort, fromMajorUnits, toMajorUnits } from "@dustinedwards/site-runtime/money";
import { DAY_MS, HOUR_MS } from "~/lib/constants";

export const DISPUTE_URGENT_HOURS = 48;

const EXPIRING_CARD_WINDOW_DAYS = 7;

/** Rows per attention category before "and N more". */
export const ATTENTION_ROWS_PER_CATEGORY = 3;

export const DISPUTE_ATTENTION_LIMIT = 5;

/** A past deadline stays surfaced as "overdue": the merchant may still be able to submit. */
export function deadlinePhrase(deadline: Date, nowMs: number): string {
  const ms = deadline.getTime() - nowMs;
  if (ms < 0) return "overdue";
  const hours = Math.floor(ms / HOUR_MS);
  if (hours < 1) return "within the hour";
  if (hours < 24) return `in ${hours}h`;
  return "tomorrow";
}

export function expiryPhrase(expiresAt: Date, nowMs: number): string {
  const days = Math.ceil((expiresAt.getTime() - nowMs) / DAY_MS);
  if (days <= 0) return "expires today";
  if (days === 1) return "expires tomorrow";
  return `expires in ${days} days`;
}

/** A card is valid through the END of its month: day 0 with the 1-based month is that month's last day. */
export function cardExpiryDate(expiresMonth: number, expiresYear: number): Date {
  return new Date(Date.UTC(expiresYear, expiresMonth, 0));
}

export function lastRunPhrase(runAt: Date, nowMs: number): string {
  const days = Math.floor((nowMs - runAt.getTime()) / DAY_MS);
  if (days <= 0) return "Last run today";
  if (days === 1) return "Last run yesterday";
  return `Last run ${days} days ago`;
}

/**
 * Still active with no pending step (a step due now or backing off counts as pending): nothing further happens without
 * a human, which the status alone does not show.
 */
export function isSequenceExhausted(
  steps: { executedAt: Date | null; result: string | null }[],
): boolean {
  return !steps.some((s) => s.executedAt === null && s.result === null);
}

export function atRiskSubtext(activeSequenceCount: number, openDisputeCount: number): string {
  const parts: string[] = [];
  if (activeSequenceCount > 0) {
    parts.push(plural(activeSequenceCount, "active sequence"));
  }
  if (openDisputeCount > 0) {
    parts.push(plural(openDisputeCount, "open dispute"));
  }
  return parts.length > 0 ? parts.join(" · ") : "All clear";
}

export function protectedSubtext(recoveredAllTimeCount: number): string {
  if (recoveredAllTimeCount === 0) return "No recoveries yet";
  return `${plural(recoveredAllTimeCount, "payment")} recovered all time`;
}

/** The floor keeps long-expired cards out. */
export function isCardInAttentionWindow(expiresAt: Date, nowMs: number): boolean {
  const end = nowMs + EXPIRING_CARD_WINDOW_DAYS * DAY_MS;
  return expiresAt.getTime() <= end && expiresAt.getTime() >= nowMs - DAY_MS;
}

/** In the console chart's order. */
export interface MovementTotals {
  newMrrCents: number;
  expansionMrrCents: number;
  contractionMrrCents: number;
  churnMrrCents: number;
  reactivationMrrCents: number;
}

/** In whole currency units; contraction and churn below zero. */
export function mrrMovementBars(
  m: MovementTotals,
  currency: string,
): { label: string; units: number }[] {
  const units = (minor: number) => Math.round(toMajorUnits(minor, currency));
  return [
    { label: "New", units: units(m.newMrrCents) },
    { label: "Expand", units: units(m.expansionMrrCents) },
    { label: "Contract", units: units(-m.contractionMrrCents) },
    { label: "Churn", units: units(-m.churnMrrCents) },
    { label: "Reactivate", units: units(m.reactivationMrrCents) },
  ];
}

/** Built from the same whole units as the bars and data table, so they never disagree. */
export function mrrMovementAlt(m: MovementTotals, currency: string): string {
  const parts = mrrMovementBars(m, currency).map(
    (b) => `${b.label} ${formatMoneyShort(fromMajorUnits(b.units, currency), currency)}`,
  );
  return `MRR movements in the latest month: ${parts.join(", ")}.`;
}

/**
 * Whether the daily sync will write an MRR snapshot: none without a connection, or when paused or canceled.
 */
export type MrrSyncState = "eligible" | "unconnected" | "paused" | "cancelled";

/** Only an eligible account is promised a snapshot date. */
export function mrrEmptySentence(state: MrrSyncState, firstSnapshot: string): string {
  switch (state) {
    case "eligible":
      return firstSnapshot;
    case "unconnected":
      return "MRR analytics start once Stripe is connected. Foxhound takes the first snapshot right after you connect, then one every day.";
    case "paused":
      return "Processing is paused for this account, so Foxhound is not taking MRR snapshots.";
    case "cancelled":
      return "This account is canceled, so Foxhound takes no MRR snapshots.";
  }
}
