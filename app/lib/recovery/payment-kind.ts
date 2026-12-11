// What failed, and so how Foxhound collects it (failed_payments.kind).

/** An invoice Stripe charges by itself: Foxhound retries the stored card and emails. */
export const KIND_INVOICE = "invoice";
/** An invoice the customer pays by hand (collection_method send_invoice): emails that open Stripe's page for it. */
export const KIND_HAND_PAID_INVOICE = "hand_paid_invoice";
/** A one-time payment made in Stripe Checkout or a Payment Link: emails that reopen that checkout. */
export const KIND_CHECKOUT = "checkout";
/** Any other one-time payment: emails that open a page finishing the same PaymentIntent. */
export const KIND_PAYMENT = "payment";

export type PaymentKind =
  | typeof KIND_INVOICE
  | typeof KIND_HAND_PAID_INVOICE
  | typeof KIND_CHECKOUT
  | typeof KIND_PAYMENT;

/** Whether Foxhound may charge a stored card for this kind. Only an invoice Stripe itself charges automatically:
 *  nobody agreed to a stored card being charged for the others. */
export function chargedByFoxhound(kind: string): boolean {
  return kind === KIND_INVOICE;
}

/** A one-time payment: no invoice behind it, and failed_payments.stripe_invoice_id holds its PaymentIntent id. */
export function isOneTimePayment(kind: string): boolean {
  return kind === KIND_CHECKOUT || kind === KIND_PAYMENT;
}
