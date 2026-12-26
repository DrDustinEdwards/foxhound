import { classifyDecline, isRetryable } from "~/lib/recovery/decline";
import type { DeclineCategory } from "~/lib/constants";
import { DECLINE_CATEGORY_LABELS } from "~/lib/recovery/labels";

// The code list for the /decline-codes library. Each code's category comes from classifyDecline, never from this list.
export interface DeclineCodeMeta {
  code: string;
  displayName: string;
}

export const DECLINE_CODES: DeclineCodeMeta[] = [
  { code: "insufficient_funds", displayName: "Insufficient Funds" },
  { code: "do_not_honor", displayName: "Do Not Honor" },
  { code: "generic_decline", displayName: "Generic Decline" },
  { code: "card_declined", displayName: "Card Declined" },
  { code: "transaction_not_allowed", displayName: "Transaction Not Allowed" },
  { code: "withdrawal_count_limit_exceeded", displayName: "Withdrawal Count Limit Exceeded" },
  { code: "processing_error", displayName: "Processing Error" },
  { code: "card_error", displayName: "Card Error" },
  { code: "issuer_not_available", displayName: "Issuer Not Available" },
  { code: "try_again_later", displayName: "Try Again Later" },
  { code: "service_unavailable", displayName: "Service Unavailable" },
  { code: "card_not_supported", displayName: "Card Not Supported" },
  { code: "reenter_transaction", displayName: "Reenter Transaction" },
  { code: "expired_card", displayName: "Expired Card" },
  { code: "invalid_expiry_month", displayName: "Invalid Expiry Month" },
  { code: "invalid_expiry_year", displayName: "Invalid Expiry Year" },
  { code: "fraudulent", displayName: "Fraudulent" },
  { code: "lost_card", displayName: "Lost Card" },
  { code: "stolen_card", displayName: "Stolen Card" },
  { code: "pickup_card", displayName: "Pickup Card" },
  { code: "restricted_card", displayName: "Restricted Card" },
  { code: "security_violation", displayName: "Security Violation" },
  { code: "revocation_of_authorization", displayName: "Revocation of Authorization" },
  { code: "do_not_try_again", displayName: "Do Not Try Again" },
  { code: "card_velocity_exceeded", displayName: "Card Velocity Exceeded" },
  { code: "incorrect_cvc", displayName: "Incorrect CVC" },
  { code: "invalid_cvc", displayName: "Invalid CVC" },
  { code: "incorrect_number", displayName: "Incorrect Number" },
  { code: "invalid_number", displayName: "Invalid Number" },
  { code: "no_action_taken", displayName: "No Action Taken" },
  { code: "currency_not_supported", displayName: "Currency Not Supported" },
  { code: "call_issuer", displayName: "Call Issuer" },
  { code: "duplicate_transaction", displayName: "Duplicate Transaction" },
];

export interface DeclineCodeView extends DeclineCodeMeta {
  category: DeclineCategory;
  retryable: boolean;
}

function toView(meta: DeclineCodeMeta): DeclineCodeView {
  const category = classifyDecline(meta.code);
  return {
    ...meta,
    category,
    retryable: isRetryable(category),
  };
}

export function listDeclineCodeViews(): DeclineCodeView[] {
  return DECLINE_CODES.map(toView);
}

/** The other codes in a code's category, for its page's "Related codes" links. */
export function relatedDeclineCodes(view: DeclineCodeView, limit = 6): DeclineCodeView[] {
  return listDeclineCodeViews()
    .filter((other) => other.category === view.category && other.code !== view.code)
    .slice(0, limit);
}

export const DECLINE_CODES_PATH = "/decline-codes";

// A code's page address joins words with hyphens (Google's URL guide); the code keeps its underscores everywhere else.
const declineCodeSlug = (code: string): string => code.replaceAll("_", "-");

export const declineCodePath = (code: string): string =>
  `${DECLINE_CODES_PATH}/${declineCodeSlug(code)}`;

export function getDeclineCodeView(slug: string): DeclineCodeView | null {
  const meta = DECLINE_CODES.find((c) => declineCodeSlug(c.code) === slug);
  return meta ? toView(meta) : null;
}

/** The app's own names, so the public decline pages and the app say the same words. */
export const CATEGORY_LABEL = DECLINE_CATEGORY_LABELS;

/** The same names in Title Case, for the library's group headings. */
export const CATEGORY_HEADING: Record<DeclineCategory, string> = {
  soft: "Soft Decline",
  network: "Network Error",
  expired: "Expired Card",
  fraud: "Suspected Fraud",
  revoked: "Revoked Authorization",
  unknown: "Unclassified Decline",
};

export const CATEGORY_ORDER: DeclineCategory[] = [
  "soft",
  "network",
  "expired",
  "fraud",
  "revoked",
  "unknown",
];
