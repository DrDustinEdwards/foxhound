// failed_payments.kind: what failed, and so how Foxhound collects it.

/** An invoice Stripe charges by itself: Foxhound retries the stored card and emails. */
export const KIND_INVOICE = "invoice";
/** An invoice the customer pays by hand (collection_method send_invoice): emails that open Stripe's page for it. */
export const KIND_HAND_PAID_INVOICE = "hand_paid_invoice";
/** A one-time payment in Stripe Checkout or a Payment Link: emails reopen that checkout. */
export const KIND_CHECKOUT = "checkout";
/** Any other one-time payment: emails that open a page finishing the same PaymentIntent. */
export const KIND_PAYMENT = "payment";

export type PaymentKind =
  | typeof KIND_INVOICE
  | typeof KIND_HAND_PAID_INVOICE
  | typeof KIND_CHECKOUT
  | typeof KIND_PAYMENT;

/** Only an invoice Stripe charges automatically: nobody agreed to a stored card being charged for the others. */
export function chargedByFoxhound(kind: string): boolean {
  return kind === KIND_INVOICE;
}

/** No invoice behind them: failed_payments.stripe_invoice_id holds the PaymentIntent id. */
export const ONE_TIME_KINDS: string[] = [KIND_CHECKOUT, KIND_PAYMENT];

export function isOneTimePayment(kind: string): boolean {
  return ONE_TIME_KINDS.includes(kind);
}

const PAYMENT_KIND_LABELS: Record<PaymentKind, string> = {
  [KIND_INVOICE]: "Subscription or invoice",
  [KIND_HAND_PAID_INVOICE]: "Invoice paid by hand",
  [KIND_CHECKOUT]: "Checkout payment",
  [KIND_PAYMENT]: "One-time payment",
};

/** An unknown kind reads as itself rather than as a wrong kind. */
export function paymentKindLabel(payment: {
  kind: string;
  stripePaymentLinkId: string | null;
}): string {
  if (payment.kind === KIND_CHECKOUT && payment.stripePaymentLinkId) return "Payment Link payment";
  return PAYMENT_KIND_LABELS[payment.kind as PaymentKind] ?? payment.kind;
}

/** Null for a subscription invoice, which most payments are. */
export function kindLine(payment: {
  kind: string;
  stripePaymentLinkId: string | null;
}): string | null {
  return payment.kind === KIND_INVOICE ? null : paymentKindLabel(payment);
}

export function recoveryPlanWords(kind: string): string {
  return chargedByFoxhound(kind)
    ? "Retries the card and emails the customer"
    : "Emails the customer a link to pay";
}

/** Said wherever a payment's email would show and the payment has none. */
export const NO_CUSTOMER_EMAIL = "No customer email on this payment, so no email can be sent";

export const NO_CUSTOMER_EMAIL_CELL = "No customer email";

export function customerLine(name: string | null, email: string): string {
  return name || email || "Unknown customer";
}

/** /test/ ahead of the path for a test-mode connection. */
function dashboardUrl(path: string, livemode: boolean): string {
  return `https://dashboard.stripe.com/${livemode ? "" : "test/"}${path}`;
}

export function stripePaymentLinkLabel(kind: string): string {
  return isOneTimePayment(kind) ? "View payment in Stripe" : "View invoice in Stripe";
}

export function stripePaymentIdLabel(kind: string): string {
  return isOneTimePayment(kind) ? "Payment ID" : "Invoice ID";
}

/** Its invoice (in_...) or, one-time, its PaymentIntent (pi_...). */
export function stripePaymentUrl(
  payment: { kind: string; stripeInvoiceId: string },
  livemode: boolean,
): string {
  const path = isOneTimePayment(payment.kind) ? "payments" : "invoices";
  return dashboardUrl(`${path}/${encodeURIComponent(payment.stripeInvoiceId)}`, livemode);
}

/** Null for a guest, who has no page there. */
export function stripeCustomerUrl(customerId: string, livemode: boolean): string | null {
  return customerId ? dashboardUrl(`customers/${encodeURIComponent(customerId)}`, livemode) : null;
}
