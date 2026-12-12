import { FAILED_PAYMENT_STATUS_UNRECOVERED } from "~/lib/constants";
import { stepResultWords } from "~/lib/recovery/payment-detail";
import { isOneTimePayment } from "~/lib/recovery/payment-kind";
import { NOT_STARTED_RESULTS } from "~/lib/recovery/step-state";

// Read by the loaders only, so the step-state tables stay out of the pages' bundles: a page gets the sentence.

/**
 * Why a failed one-time payment Foxhound recorded was never emailed about, in the merchant's words, or null when its
 * emails ran (or are running) or it is not one of those. Such a payment is stored as not recovered
 * (failed_unrecovered), the status a sequence that ran out also has, and reads "Failed" unless the screen says this
 * instead: a deliberate hold, not an error. Either every planned email carries the guard that stopped it before it
 * started (webhooks/one-time-caps.ts, one-time-handlers.ts), or none was planned: no address, the merchant's one-time
 * emails off, or a failure already a week old when Foxhound first saw it (one-time-handlers.ts ONE_TIME_FRESH_MS).
 */
export function notEmailedReason(
  payment: { status: string; kind: string; customerEmail: string },
  steps: readonly { executedAt: unknown; result: string | null }[],
): string | null {
  if (payment.status !== FAILED_PAYMENT_STATUS_UNRECOVERED || !isOneTimePayment(payment.kind)) {
    return null;
  }
  if (steps.length === 0) {
    return payment.customerEmail.trim() === ""
      ? "Not emailed: the payment has no email address"
      : "Not emailed: one-time payment emails were off, or it was over a week old when Foxhound first saw it";
  }
  const held = steps.every(
    (s) => s.executedAt === null && NOT_STARTED_RESULTS.includes(s.result ?? ""),
  );
  return held ? stepResultWords(steps[0].result, false) : null;
}
