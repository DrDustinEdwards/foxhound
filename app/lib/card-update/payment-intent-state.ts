import type Stripe from "stripe";

// What /p/:token shows for a failed one-time payment (failed_payments.kind "payment"), read off the live
// PaymentIntent on the merchant's account and never off the URL: a query string only says the customer came back.

export type PayView =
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

/** PaymentIntent statuses with nothing left for a customer to pay. */
export const CLOSED_STATUSES: ReadonlySet<string> = new Set([
  "succeeded",
  "canceled",
  "processing",
  "requires_capture",
]);

/**
 * The page's view of a PaymentIntent. `returned` is true when Stripe.js sent the customer back from confirming, so
 * a PaymentIntent that is still payable then means the attempt was declined (the page says so above the form).
 */
export function payViewFor(
  status: Stripe.PaymentIntent.Status,
  returned: boolean,
): { view: PayView; declined: boolean } {
  switch (status) {
    case "succeeded":
      return { view: returned ? "paid" : "resolved", declined: false };
    case "processing":
    case "requires_capture":
      return { view: "processing", declined: false };
    case "canceled":
      return { view: "canceled", declined: false };
    default:
      // requires_payment_method, requires_confirmation, requires_action
      return { view: "pay", declined: returned };
  }
}
