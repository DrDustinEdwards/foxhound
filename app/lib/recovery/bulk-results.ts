import { visibleSelection } from "capsomer/behavior/bulk-bar";

import { FAILED_PAYMENT_STATUS_ACTIVE } from "~/lib/constants";
import type { ManualActionOutcome } from "./manual-actions.server";

// Client-safe: imports only a type from any .server module.

/** Checked on the server against a hand-made POST. */
export const BULK_ACTION_INTENTS = ["trigger", "mark_recovered", "cancel"] as const;
export type BulkActionIntent = (typeof BULK_ACTION_INTENTS)[number];

export function isBulkActionIntent(value: unknown): value is BulkActionIntent {
  return (BULK_ACTION_INTENTS as readonly unknown[]).includes(value);
}

export type BulkFailureReason =
  | "not_found"
  | "not_active"
  | "already_resolved"
  | "write_failed"
  | "no_pending_step"
  | "unknown_step_type"
  | "processing_paused"
  | "customer_unsubscribed"
  | "send_retrying"
  | "step_failed"
  | "step_changed"
  | "retry_skipped"
  | "live_sends_disabled"
  /** Its own value: an unexpected outcome is a finding, not a silent success. */
  | "unexpected";

export interface BulkItemResult {
  id: string;
  ok: boolean;
  reason: BulkFailureReason | null;
  /**
  /** E.g. the stored step result or the offending step type. */
  detail: string | null;
}

export interface BulkActionResult {
  intent: string;
  results: BulkItemResult[];
}

/** Refused whole, before any payment was touched. */
export interface BulkActionRefusal {
  refused: "empty" | "over_ceiling" | "unknown_intent";
  submitted: number;
  ceiling: number;
}

export function isBulkRefusal(
  value: BulkActionResult | BulkActionRefusal,
): value is BulkActionRefusal {
  return "refused" in value;
}

export function toItemResult(id: string, outcome: ManualActionOutcome): BulkItemResult {
  if (outcome.ok) {
    return {
      id,
      ok: true,
      reason: null,
      detail: outcome.intent === "trigger" ? outcome.result : null,
    };
  }
  switch (outcome.reason) {
    case "not_found":
    case "not_active":
    case "already_resolved":
    case "write_failed":
    case "no_pending_step":
    case "processing_paused":
    case "customer_unsubscribed":
    case "send_retrying":
    case "step_changed":
    case "retry_skipped":
    case "live_sends_disabled":
      return { id, ok: false, reason: outcome.reason, detail: null };
    case "unknown_step_type":
      return { id, ok: false, reason: "unknown_step_type", detail: outcome.stepType };
    case "step_failed":
      return { id, ok: false, reason: "step_failed", detail: outcome.result };
    default:
      return { id, ok: false, reason: "unexpected", detail: null };
  }
}

/** Failures first, then successes, each group in input order. */
export function orderForDisplay(results: readonly BulkItemResult[]): BulkItemResult[] {
  return [...results.filter((r) => !r.ok), ...results.filter((r) => r.ok)];
}

/** Failed ids stay selected, so the next click retries exactly those. */
export function failedIds(results: readonly BulkItemResult[]): string[] {
  return results.filter((r) => !r.ok).map((r) => r.id);
}

/** Selected, on screen (so a filter never leaves a hidden row counted or sent), and active. */
export function actionableSelection(
  selected: ReadonlySet<string>,
  rows: readonly { id: string; status: string }[],
): string[] {
  const active = new Set(
    rows.filter((r) => r.status === FAILED_PAYMENT_STATUS_ACTIVE).map((r) => r.id),
  );
  return visibleSelection(selected, rows).filter((id) => active.has(id));
}
