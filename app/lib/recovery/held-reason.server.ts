import {
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_UNRECOVERED,
  FAILED_PAYMENT_STATUS_WAITING,
} from "~/lib/constants";
import { stepResultWords } from "~/lib/recovery/payment-detail";
import { isOneTimePayment } from "~/lib/recovery/payment-kind";
import { NOT_STARTED_RESULTS } from "~/lib/recovery/step-state";

// Read by the loaders only, so the step-state tables stay out of the pages' bundles: a page gets the sentence.

/** What a payment waiting its turn says (constants.ts FAILED_PAYMENT_STATUS_WAITING). */
const WAITING_REASON = "Waiting: Foxhound is emailing this customer about another payment first";

/** What an open payment says while recovery has never been on (settings/queries.server.ts readRecoverySwitch). */
const RECOVERY_OFF_REASON = "Waiting: recovery is off";

/**
 * Why a failed payment is not being chased, or null. An invoice is held only when too old as recovery was first
 * turned on. A one-time payment is WAITING behind another of the customer's, or held as failed_unrecovered, which
 * reads "Failed" unless this says it was deliberate: a guard stopped every planned email before it started, or
 * none was planned (no address, one-time emails off, or already a week old).
 */
export function heldReason(
  payment: { status: string; kind: string; customerEmail: string },
  steps: readonly { executedAt: unknown; result: string | null }[],
  recoveryNeverOn: boolean,
): string | null {
  if (recoveryNeverOn && payment.status === FAILED_PAYMENT_STATUS_ACTIVE)
    return RECOVERY_OFF_REASON;
  if (payment.status === FAILED_PAYMENT_STATUS_WAITING) return WAITING_REASON;
  if (payment.status !== FAILED_PAYMENT_STATUS_UNRECOVERED) return null;
  if (steps.length === 0) {
    if (!isOneTimePayment(payment.kind)) return null;
    return payment.customerEmail.trim() === ""
      ? "Not emailed: the payment has no email address"
      : "Not emailed: one-time payment emails were off, or it was over a week old when Foxhound first saw it";
  }
  const held = steps.every(
    (s) => s.executedAt === null && NOT_STARTED_RESULTS.includes(s.result ?? ""),
  );
  return held ? stepResultWords(steps[0].result, false) : null;
}
