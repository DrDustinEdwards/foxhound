// The payment detail page's client-safe pieces: the route component calls these, so nothing here may import a
// `.server` module.

import { titleCase } from "@drdustinedwards/site-helpers/text";
import type { Tone as StatusTone } from "capsomer/react/status";

import type { AttributionKind } from "~/lib/constants";
import { ATTRIBUTION_KIND_LABELS, type Tone } from "~/lib/recovery/labels";

/** Foxhound's three tones as Capsomer's status tones. */
export const PILL_TONE: Record<Tone, StatusTone | undefined> = {
  success: "ok",
  failure: "crit",
  neutral: undefined,
};

const STEP_RESULT_WORDS: Record<string, string> = {
  email_sent: "Email sent",
  email_failed: "Email failed",
  email_covered: "Included in another payment's email",
  email_skipped_sends_off: "Skipped: customer emails and retries off",
  email_skipped_one_time_off: "Skipped: one-time payment emails off",
  email_skipped_unconfirmed: "Skipped: could not confirm the payment was still owed",
  email_skipped_checkout_closed: "Skipped: the checkout has closed",
  email_skipped_blocked: "Not emailed: Stripe blocked the payment",
  email_skipped_fraud_decline: "Not emailed: declined as suspected fraud",
  // The recipient's daily email limit, and before payments waited their turn, the one-at-a-time limit too.
  email_skipped_recipient_limit:
    "Not emailed: this customer was already being emailed about other payments",
  email_skipped_account_limit: "Not emailed: too many failed one-time payments in an hour",
  email_skipped_bill_overdue: "Not emailed: your Foxhound bill was overdue",
  retry_succeeded: "Payment recovered",
  retry_card_declined: "Card declined",
  retry_failed: "Retry failed",
  retry_error: "Retry error",
  retry_no_connection: "Not retried: Stripe is not connected",
  // An expired card's day 21 retry that did not charge (card-change.ts).
  retry_skipped_card_unchanged: "Skipped: card not updated",
  retry_skipped_unverified: "Skipped: card update not confirmed",
  // A customer who won a dispute against the merchant is not charged again.
  retry_skipped_dispute_lost: "Skipped: lost dispute on record",
  retry_skipped_dispute_open: "Skipped: the customer has an open dispute",
  retry_skipped_recovery_off: "Skipped: customer emails and retries off",
  retry_skipped_attempt_limit: "Skipped: this card has reached the retry limit",
  retry_skipped_do_not_try_again: "Skipped: the card network said not to retry",
  retry_skipped_hard_decline: "Skipped: a retry cannot fix this decline",
  retry_skipped_invoice_closed: "Skipped: the invoice was no longer open",
  retry_skipped_subscription_ended: "Skipped: the subscription has ended",
  retry_skipped_stripe_retrying: "Skipped: Stripe is still retrying",
  retry_skipped_hand_paid: "Skipped: the customer pays this invoice by hand",
  skipped_too_old: "Not started: the payment was too old when you turned recovery on",
  cancelled: "Canceled",
};

/** How a step went. One that has not run is pending while its payment is open, and not needed once it is settled. */
export function stepResultWords(result: string | null, executed: boolean, settled = false): string {
  if (!result && !executed) return settled ? "Not needed" : "Pending";
  if (!result) return "Executed";
  return STEP_RESULT_WORDS[result] ?? titleCase(result);
}

export function declineValueClass(category: string): string {
  switch (category) {
    case "soft":
      return "fh-blue";
    case "network":
      return "fh-caution";
    case "expired":
      return "fh-brand";
    case "fraud":
      return "fh-red";
    default:
      return "fh-quiet";
  }
}

export function statusValueClass(status: string): string {
  switch (status) {
    case "active":
      return "fh-brand";
    case "recovered":
      return "fh-green";
    case "failed_unrecovered":
      return "fh-red";
    default:
      return "fh-quiet";
  }
}

export function recoveredViaWords(kind: AttributionKind): string {
  return kind === "manual" ? "manually marked" : ATTRIBUTION_KIND_LABELS[kind];
}

export const ACTION_LABELS = {
  trigger: "Step triggered",
  mark_recovered: "Marked recovered",
  cancel: "Recovery stopped",
  resend: "Email resent",
} as const;

export type DetailActionIntent = keyof typeof ACTION_LABELS;

export function isDetailActionIntent(value: unknown): value is DetailActionIntent {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(ACTION_LABELS, value);
}

export function actionSuccessNotice(
  intent: DetailActionIntent,
  trigger?: { action: "retry" | "email"; result: string },
): string {
  if (intent === "trigger" && trigger?.action === "retry" && trigger.result !== "retry_succeeded") {
    return trigger.result === "retry_card_declined"
      ? "Step triggered, but the card was declined."
      : "Step triggered, but the retry did not succeed.";
  }
  return `${ACTION_LABELS[intent]} successful`;
}

export interface ActionResult {
  tone: "ok" | "crit";
  message: string;
}

export function visibleActionResult(input: {
  actionData: unknown;
  pendingIntent: unknown;
}): ActionResult | null {
  const { actionData, pendingIntent } = input;
  if (isDetailActionIntent(pendingIntent)) return null;
  if (!actionData || typeof actionData !== "object") return null;
  if ("error" in actionData && typeof actionData.error === "string")
    return { tone: "crit", message: actionData.error };
  if ("notice" in actionData && typeof actionData.notice === "string") {
    return { tone: "ok", message: actionData.notice };
  }
  return null;
}

/** The hold on a success message before it clears. An error stays until the next action. */
export const ACTION_SUCCESS_CLEAR_MS = 2000;

/** The hold on "Saved" beside Save note. */
export const NOTE_SAVED_CLEAR_MS = 2000;

/** A result that clears on its own: a success notice (an error stays). */
export function isNotice(result: object): boolean {
  return "notice" in result;
}

// The action row. "Stop recovery", not "Cancel recovery".
export const MANUAL_ACTIONS = [
  { intent: "trigger", label: "Trigger next step now", variant: "primary", needs: "nextStep" },
  { intent: "mark_recovered", label: "Mark as recovered", variant: "default", needs: null },
  { intent: "cancel", label: "Stop recovery", variant: "danger", needs: null },
  { intent: "resend", label: "Resend last email", variant: "default", needs: "lastEmail" },
] as const;

export const BACK_LINK_REAL = { href: "/recovery/payments", label: "Back to payments" };
export const BACK_LINK_DEMO = { href: "/recovery/payments", label: "Back to payments" };

/** The demo title on every control that needs a Stripe account. */
export const DEMO_DISABLED_REASON = "Connect Stripe to use this";
