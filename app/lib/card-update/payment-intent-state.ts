import type Stripe from "stripe";

// What /p/:token shows for a failed one-time payment (failed_payments.kind "payment"), read off the live
// PaymentIntent on the merchant's account and never off the URL: a query string only says the customer came back.

type PayView =
  /** The customer can pay it now: the Payment Element is mounted on the same PaymentIntent. */
  | "pay"
  /** The customer came back and it succeeded. */
  | "paid"
  /** It succeeded earlier (or elsewhere): nothing to do. */
  | "resolved"
  /** Paid, and Stripe is still settling it (a bank debit, or a capture the merchant has yet to make). */
  | "processing"
  /** The merchant canceled it: nothing is owed here. */
  | "canceled";

/**
 * What the page shows for each PaymentIntent status with nothing left for a customer to pay. Every other status
 * (requires_payment_method, requires_confirmation, requires_action) is still payable.
 */
const CLOSED_VIEWS: ReadonlyMap<string, Exclude<PayView, "pay" | "paid">> = new Map([
  ["succeeded", "resolved"],
  ["processing", "processing"],
  ["requires_capture", "processing"],
  ["canceled", "canceled"],
]);

/** PaymentIntent statuses with nothing left for a customer to pay. */
export const CLOSED_STATUSES: ReadonlySet<string> = new Set(CLOSED_VIEWS.keys());

/**
 * The page's view of a PaymentIntent. `returned` is true when the customer is back from paying on this page (the
 * action's redirect, or Stripe's after 3D Secure), so a PaymentIntent that is still payable then means the attempt
 * was declined (the page says so above the form), and one that succeeded was paid on this visit.
 */
export function payViewFor(
  status: Stripe.PaymentIntent.Status,
  returned: boolean,
): { view: PayView; declined: boolean } {
  const closed = CLOSED_VIEWS.get(status);
  if (!closed) return { view: "pay", declined: returned };
  return { view: closed === "resolved" && returned ? "paid" : closed, declined: false };
}
