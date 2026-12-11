import { CLOSED_STATUSES } from "~/lib/card-update/payment-intent-state";
import { isOneTimePayment } from "~/lib/recovery/payment-kind";
import {
  canReachConnection,
  reachConnection,
  type ConnectionCredential,
} from "~/lib/stripe/connection-client";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";

/**
 * Whether an email about a failed one-time payment must wait this tick. Read from Stripe just before the send, so a
 * customer is never asked for a payment that has gone through: payment_intent.succeeded normally ends the recovery
 * first, and this covers the gap while that event is late. It HOLDS on anything it cannot rule out (the payment paid,
 * settling, authorized or canceled, the account unreachable, a failed read): a held step stays pending for the next tick, and a late
 * email costs less than a wrong one. Never holds a payment that is not one-time.
 */
export async function holdOneTimeEmail(
  env: Env,
  row: { kind?: string; invoiceId: string; connection: ConnectionCredential | null },
): Promise<boolean> {
  if (!row.kind || !isOneTimePayment(row.kind)) return false;
  if (!canReachConnection(row.connection)) return true;
  try {
    const stripe = await reachConnection(env, row.connection);
    // For a one-time payment the row's id is its PaymentIntent (failed_payments.stripe_invoice_id).
    const paymentIntent = await stripe.paymentIntents.retrieve(row.invoiceId);
    return CLOSED_STATUSES.has(paymentIntent.status);
  } catch (err) {
    logEvent("one_time_status_read_failed", { error: errorMessage(err) }, { level: "error" });
    return true;
  }
}
