import type { BadgeTone } from "~/lib/recovery/labels";
import type { DeclineCategory } from "~/lib/constants";
import { RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";

import type { DeclineCodeView } from "./codes";

/**
 * How long the fraud sequence runs, in days: its last step's offset, read from
 * the schedule rather than typed.
 */
const FRAUD_SEQUENCE_DAYS = Math.round(
  Math.max(...RECOVERY_SCHEDULES.fraud.map((s) => s.offsetHours)) / 24,
);

// Shared, category-driven presentation for the /decline-codes surfaces. None of
// this is per-code hand-authored: it derives entirely from the
// classifyDecline()/isRetryable() outputs already carried on a DeclineCodeView
// (app/lib/decline-codes/codes.ts), so the "how Foxhound recovers it" section
// can never say something the recovery engine does not actually do.

export function categoryBadgeTone(category: DeclineCategory): BadgeTone {
  if (category === "fraud") return "failure";
  if (category === "expired") return "neutral";
  if (category === "revoked") return "neutral";
  if (category === "unknown") return "neutral";
  return "success"; // soft, network: both silently retryable
}

// The category's status badge, on the decline-codes hub and on each code's page.
export const CATEGORY_STATUS_LABEL: Record<DeclineCategory, string> = {
  soft: "Retries automatically",
  network: "Retries automatically",
  expired: "Needs card update",
  fraud: "Never retried",
  revoked: "Cancel or update",
  unknown: "No automatic retry",
};

export function recoveryApproach(view: DeclineCodeView): string {
  if (view.category === "fraud") {
    return `Foxhound never retries a fraud or security decline. It sends emails over ${FRAUD_SEQUENCE_DAYS} days with a link to update the card. The emails do not say why the payment was declined. Use Stop recovery on the payment to send none to a suspicious account.`;
  }
  if (view.category === "expired") {
    return "Charging the card again with the same expiry does not work. Foxhound emails the customer a link to update the card. No login is needed. It can also warn the customer before the renewal date when the stored card is about to expire.";
  }
  if (view.category === "revoked") {
    return "The cardholder told the bank to stop recurring charges. Foxhound does not retry. It sends one email. The customer can add a new payment method or let the subscription end. Nothing more is sent.";
  }
  if (view.category === "unknown") {
    return "Foxhound has no rule for this code yet. It does not retry the card. It sends emails with a link to update the card.";
  }
  // soft, network (retryable === true)
  return "Foxhound retries the card first. The timing depends on the decline. The customer hears nothing when a retry works. Emails follow when it does not. Each one is written in your brand voice and has a link to update the card.";
}
