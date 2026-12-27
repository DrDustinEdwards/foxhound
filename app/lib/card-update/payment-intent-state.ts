import type Stripe from "stripe";

// What /p/:token shows for a failed one-time payment, read off the live PaymentIntent, never the URL.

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

/** Every other status is still payable. */
const CLOSED_VIEWS: ReadonlyMap<string, Exclude<PayView, "pay" | "paid">> = new Map([
  ["succeeded", "resolved"],
  ["processing", "processing"],
  ["requires_capture", "processing"],
  ["canceled", "canceled"],
]);

export const CLOSED_STATUSES: ReadonlySet<string> = new Set(CLOSED_VIEWS.keys());

/** `returned`: the customer is back from paying here, so still payable means declined and succeeded means paid now. */
export function payViewFor(
  status: Stripe.PaymentIntent.Status,
  returned: boolean,
): { view: PayView; declined: boolean } {
  const closed = CLOSED_VIEWS.get(status);
  if (!closed) return { view: "pay", declined: returned };
  return { view: closed === "resolved" && returned ? "paid" : closed, declined: false };
}
