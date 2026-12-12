// What failed, and so how Foxhound collects it (failed_payments.kind).

/** An invoice Stripe charges by itself: Foxhound retries the stored card and emails. */
export const KIND_INVOICE = "invoice";
/** An invoice the customer pays by hand (collection_method send_invoice): emails that open Stripe's page for it. */
export const KIND_HAND_PAID_INVOICE = "hand_paid_invoice";
/** A one-time payment made in Stripe Checkout or a Payment Link (failed_payments.stripe_payment_link_id says which):
 *  emails that reopen that checkout. */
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

/** The one-time kinds: no invoice behind them, and failed_payments.stripe_invoice_id holds the PaymentIntent id. */
export const ONE_TIME_KINDS: string[] = [KIND_CHECKOUT, KIND_PAYMENT];

export function isOneTimePayment(kind: string): boolean {
  return ONE_TIME_KINDS.includes(kind);
}

/** What each kind is called on every screen, in a merchant's words. */
const PAYMENT_KIND_LABELS: Record<PaymentKind, string> = {
  [KIND_INVOICE]: "Subscription or invoice",
  [KIND_HAND_PAID_INVOICE]: "Invoice paid by hand",
  [KIND_CHECKOUT]: "Checkout payment",
  [KIND_PAYMENT]: "One-time payment",
};

/** The payment's plain label: a checkout that came from a Payment Link is called that, and an unknown kind reads as
 *  itself rather than as a wrong kind. */
export function paymentKindLabel(payment: {
  kind: string;
  stripePaymentLinkId: string | null;
}): string {
  if (payment.kind === KIND_CHECKOUT && payment.stripePaymentLinkId) return "Payment Link payment";
  return PAYMENT_KIND_LABELS[payment.kind as PaymentKind] ?? payment.kind;
}

/** The payment's label as a line under its customer, null for a subscription invoice, which most payments are. */
export function kindLine(payment: {
  kind: string;
  stripePaymentLinkId: string | null;
}): string | null {
  return payment.kind === KIND_INVOICE ? null : paymentKindLabel(payment);
}

/** What Foxhound does about a failure of this kind: only an invoice Stripe charges itself has a card to retry. */
export function recoveryPlanWords(kind: string): string {
  return chargedByFoxhound(kind)
    ? "Retries the card and emails the customer"
    : "Emails the customer a link to pay";
}

/** Said wherever a payment's email would show and the payment has none. */
export const NO_CUSTOMER_EMAIL = "No customer email on this payment, so no email can be sent";

/** The same, as a spreadsheet cell. */
export const NO_CUSTOMER_EMAIL_CELL = "No customer email";

/** A payment's customer as one line: the name, else the email, else plainly that neither is known. */
export function customerLine(name: string | null, email: string): string {
  return name || email || "Unknown customer";
}

/** Where a payment's id goes in the Stripe Dashboard: /test/ ahead of the path for a test-mode connection. */
function dashboardUrl(path: string, livemode: boolean): string {
  return `https://dashboard.stripe.com/${livemode ? "" : "test/"}${path}`;
}

/** What "View ... in Stripe" is called: an invoice, or the one-time payment. */
export function stripePaymentLinkLabel(kind: string): string {
  return isOneTimePayment(kind) ? "View payment in Stripe" : "View invoice in Stripe";
}

/** The label for the id failed_payments.stripe_invoice_id holds. */
export function stripePaymentIdLabel(kind: string): string {
  return isOneTimePayment(kind) ? "Payment ID" : "Invoice ID";
}

/** The failed payment in the Stripe Dashboard: its invoice (in_...) or, for a one-time payment, its PaymentIntent (pi_...). */
export function stripePaymentUrl(
  payment: { kind: string; stripeInvoiceId: string },
  livemode: boolean,
): string {
  const path = isOneTimePayment(payment.kind) ? "payments" : "invoices";
  return dashboardUrl(`${path}/${encodeURIComponent(payment.stripeInvoiceId)}`, livemode);
}

/** The customer in the Stripe Dashboard; null for a guest (no customer id), who has no page there. */
export function stripeCustomerUrl(customerId: string, livemode: boolean): string | null {
  return customerId ? dashboardUrl(`customers/${encodeURIComponent(customerId)}`, livemode) : null;
}
