import type { AttributionKind, DeclineCategory } from "~/lib/constants";
import { EMAIL_LISTED, RETRY_NEW_CARD } from "./schedule";

export const DECLINE_CATEGORY_LABELS: Record<DeclineCategory, string> = {
  soft: "Soft decline",
  network: "Network error",
  expired: "Expired card",
  fraud: "Suspected fraud",
  revoked: "Revoked authorization",
  unknown: "Unclassified decline",
};

export const ATTRIBUTION_KIND_LABELS: Record<AttributionKind, string> = {
  foxhound_retry: "Foxhound retry",
  email_engaged: "Email engaged",
  card_update: "Card update",
  stripe_baseline: "Stripe baseline",
  // Never billable.
  manual: "Manual",
};

export const FAILED_PAYMENT_STATUS_LABELS: Record<string, string> = {
  active: "Active",
  recovered: "Recovered",
  failed_unrecovered: "Failed",
  cancelled: "Canceled",
  // The merchant's question ("who is working this"), not the column value.
  stripe_retrying: "Stripe retrying",
  waiting: "Waiting",
};

/** A deliberate hold (heldReason), so neutral, never a failure. */
export const NOT_EMAILED_STATUS_LABEL = "Not emailed";

export type Tone = "neutral" | "success" | "failure";

/** "purple" is win-back attribution only. */
export type BadgeTone = Tone | "purple";

/** success and failure words already say the state, so they draw no glyph. */
export const BADGE_PILL: Record<
  BadgeTone,
  { variant: "tag"; tone?: "ok" | "crit"; glyph?: false; family?: string }
> = {
  success: { variant: "tag", tone: "ok", glyph: false },
  failure: { variant: "tag", tone: "crit", glyph: false },
  neutral: { variant: "tag" },
  purple: { variant: "tag", family: "purple" },
};

const STEP_RESULT_TONE: Record<string, Tone> = {
  retry_succeeded: "success",
  email_sent: "success",
  card_updated: "success",
  retry_card_declined: "failure",
  retry_error: "failure",
  retry_failed: "failure",
  retry_no_connection: "failure",
  email_failed: "failure",
};

/** No result or an unrecognized one reads neutral. */
export function stepResultTone(result: string | null): Tone {
  if (!result) return "neutral";
  return STEP_RESULT_TONE[result] ?? "neutral";
}

/** "active" is neutral, never the reserved brand accent. */
export function failedPaymentStatusTone(status: string): Tone {
  if (status === "recovered") return "success";
  if (status === "failed_unrecovered") return "failure";
  return "neutral";
}

export interface RecoveryLifecycleInput {
  refundedAt: Date | null;
  disputedAt: Date | null;
}

export const RECOVERY_LIFECYCLE_LABELS = {
  refunded: "Refunded",
  disputed: "Disputed",
  recovered: "Recovered",
} as const;
export type RecoveryLifecycleStatus = keyof typeof RECOVERY_LIFECYCLE_LABELS;

/** Read from refunded_at / disputed_at (app/db/billable.ts), NEVER attribution_kind, which says nothing
 *  about whether the money stuck or is billable. */
export function recoveryLifecycleStatus(recovery: RecoveryLifecycleInput): RecoveryLifecycleStatus {
  if (recovery.refundedAt) return "refunded";
  if (recovery.disputedAt) return "disputed";
  return "recovered";
}

export function recoveryLifecycleTone(recovery: RecoveryLifecycleInput): Tone {
  return recoveryLifecycleStatus(recovery) === "recovered" ? "success" : "failure";
}

/** "retry_early" -> "Retry (early)"; "email_day3" -> "Email (day 3)". card_update is a customer signal, not a
 *  scheduled step. */
export function formatStepType(stepType: string): string {
  if (stepType === "card_update") return "Card update";
  if (stepType === RETRY_NEW_CARD) return "Retry (new card)";
  if (stepType === EMAIL_LISTED) return "Email";
  const [kind, ...rest] = stepType.split("_");
  const kindLabel = kind === "retry" ? "Retry" : kind === "email" ? "Email" : kind;
  const detail = rest.join(" ").replace(/day(\d+)/, "day $1");
  return detail ? `${kindLabel} (${detail})` : kindLabel;
}

/** No vendor name and no accusation: the merchant needs to know the click was not billed and why. */
const CLICK_SUSPECT_LABELS: Record<string, string> = {
  too_fast: "opened by a scanner, too fast to be a person",
  honeypot: "an automated client followed every link",
};

export function clickSuspectLabel(reason: string): string {
  return CLICK_SUSPECT_LABELS[reason] ?? "not verified as a person";
}
