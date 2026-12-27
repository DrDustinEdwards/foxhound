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
 * Why a failed payment is not being chased, in the merchant's words, or null when its sequence ran (or is running).
 * An invoice is held only when it was too old as recovery was first turned on. For a one-time payment, either it is
 * WAITING its turn behind another payment of the same customer, or it is recorded as not recovered (failed_unrecovered), the status a sequence that ran out also has,
 * which reads "Failed" unless the screen says this instead: a deliberate hold, not an error. Then either every planned
 * email carries the guard that stopped it before it started (webhooks/one-time-caps.ts, one-time-handlers.ts), or
 * none was planned: no address, the merchant's one-time emails off, or a failure already a week old when Foxhound
 * first saw it (one-time-handlers.ts ONE_TIME_FRESH_MS) or as recovery was first turned on.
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
