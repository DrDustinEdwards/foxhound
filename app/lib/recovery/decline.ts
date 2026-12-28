import type { DeclineCategory } from "~/lib/constants";

// The one classification of Stripe decline codes. Money path fails CLOSED: an unrecognized or null code is
// "unknown", a no-auto-retry bucket, never "soft".

const SOFT_CODES = new Set([
  "insufficient_funds",
  "do_not_honor",
  "generic_decline",
  "card_declined",
  "withdrawal_count_limit_exceeded",
  // Stripe: attempt the payment again. Not "network", whose email blames the connection.
  "approve_with_id",
]);

const NETWORK_CODES = new Set([
  "processing_error",
  "card_error",
  "issuer_not_available",
  "try_again_later",
  "service_unavailable",
  "reenter_transaction",
]);
// card_not_supported is left to "unknown" (email only): per Stripe's decline-code table the customer must use
// another card, so a same-card retry cannot work.

const EXPIRED_CODES = new Set(["expired_card", "invalid_expiry_month", "invalid_expiry_year"]);

const FRAUD_CODES = new Set([
  "fraudulent",
  "lost_card",
  "stolen_card",
  "pickup_card",
  "restricted_card",
  "security_violation",
  // Never retry this charge.
  "do_not_try_again",
  // On Stripe's hard decline list.
  "transaction_not_allowed",
]);

// The cardholder revoked authorization: one email, never a retry or a dunning sequence.
const REVOKED_CODES = new Set(["revocation_of_authorization", "revocation_of_all_authorizations"]);

export function classifyDecline(code: string | null | undefined): DeclineCategory {
  if (!code) return "unknown";
  if (SOFT_CODES.has(code)) return "soft";
  if (NETWORK_CODES.has(code)) return "network";
  if (EXPIRED_CODES.has(code)) return "expired";
  if (REVOKED_CODES.has(code)) return "revoked";
  if (FRAUD_CODES.has(code)) return "fraud";
  return "unknown";
}

export function isRetryable(category: DeclineCategory): boolean {
  return category === "soft" || category === "network";
}

/**
 * Stripe runs next_payment_attempt for these only once a new payment method is attached
 * (docs.stripe.com/billing/revenue-recovery/smart-retries).
 */
export function isHardDecline(category: DeclineCategory): boolean {
  return category === "expired" || category === "revoked" || category === "fraud";
}

/**
 * Candidates in the caller's order of trust. Stripe's charge failure_code is the generic "card_declined" while the
 * issuer's reason is in decline_code, so a generic code yields to any specific one.
 */
export function pickDeclineCode(candidates: (string | null | undefined)[]): string | null {
  const present = candidates.filter((c): c is string => !!c);
  return present.find((c) => c !== "card_declined") ?? present[0] ?? null;
}

/**
 * The card network's advice code overrides only soft, network and unknown; expired, fraud and revoked are
 * already as strict.
 */
export function applyNetworkAdvice(
  category: DeclineCategory,
  adviceCode: string | null | undefined,
): DeclineCategory {
  if (category !== "soft" && category !== "network" && category !== "unknown") return category;
  if (adviceCode === "do_not_try_again") return classifyDecline("do_not_try_again");
  if (adviceCode === "confirm_card_data") return "expired";
  return category;
}
