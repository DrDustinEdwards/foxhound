import type Stripe from "stripe";

// Where a customer whose one-time Checkout or Payment Link payment failed goes to pay it, on the merchant's own
// Stripe account (failed_payments.kind "checkout"; failed_payments.stripe_invoice_id holds the PaymentIntent id).
// Foxhound charges nothing here: the customer pays on Stripe's page or the merchant's, and Stripe's own
// payment_intent.succeeded records the recovery.

export type CheckoutDestination =
  /** Nothing to do: the PaymentIntent has succeeded or its session is complete. */
  | { kind: "paid" }
  /** Send the customer to `url`; `via` says which of the four ways was open. `total` is what the session asks for
   *  now, when Stripe gives it. */
  | {
      kind: "redirect";
      url: string;
      via: "session" | "recovery" | "payment_link" | "cancel_url";
      total?: { amountCents: number; currency: string };
    }
  /** No way back to a payment from here: the page says to contact the merchant. */
  | { kind: "unavailable" };

/** A URL the customer may be sent to: https only. Anything else (javascript:, http:, a malformed string) is null, so a merchant's cancel_url cannot turn this page into an open redirect to a script or a plain-text page. */
function httpsUrl(value: string | null | undefined): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/**
 * The Payment Link's own page, with the customer's email prefilled when it is known (`prefilled_email`, which the
 * customer can still edit; docs.stripe.com/payment-links/customize, "Customize checkout with URL parameters").
 * Null when the link is gone or deactivated, which Stripe answers with an expiry page.
 */
async function paymentLinkUrl(
  stripe: Stripe,
  link: string | Stripe.PaymentLink,
  email: string | null,
): Promise<string | null> {
  const found = typeof link === "string" ? await stripe.paymentLinks.retrieve(link) : link;
  if (!found.active) return null;
  const url = httpsUrl(found.url);
  if (!url) return null;
  if (email) url.searchParams.set("prefilled_email", email);
  return url.toString();
}

/**
 * Resolve where to send the customer, in this order: the same open session (same PaymentIntent), the session's
 * recovery URL while it has not expired, the Payment Link it came from, the merchant's cancel_url, else nothing.
 * A succeeded PaymentIntent or a complete session is "paid" before any of them.
 *
 * `now` is epoch milliseconds. Stripe errors propagate; the caller shows its own message and never logs them.
 */
export async function resolveCheckoutDestination(input: {
  /** The connected account's client (reachConnection). */
  stripe: Stripe;
  paymentIntentId: string;
  /** The customer's email, when the recovery row has one, for the Payment Link's prefilled_email. */
  customerEmail?: string | null;
  now?: number;
}): Promise<CheckoutDestination> {
  const { stripe } = input;
  const now = input.now ?? Date.now();
  const [intent, sessions] = await Promise.all([
    stripe.paymentIntents.retrieve(input.paymentIntentId),
    stripe.checkout.sessions.list({ payment_intent: input.paymentIntentId, limit: 1 }),
  ]);
  const session = sessions.data[0];
  if (intent.status === "succeeded" || session?.status === "complete") return { kind: "paid" };
  if (!session) return { kind: "unavailable" };

  const total =
    session.amount_total != null && session.currency
      ? { amountCents: session.amount_total, currency: session.currency }
      : undefined;
  const open = session.status === "open" ? httpsUrl(session.url) : null;
  if (open) return { kind: "redirect", url: open.toString(), via: "session", total };

  const recovery = session.after_expiration?.recovery;
  const recoveryUrl = httpsUrl(recovery?.url);
  if (recoveryUrl && (recovery?.expires_at ?? 0) * 1000 > now) {
    return { kind: "redirect", url: recoveryUrl.toString(), via: "recovery", total };
  }

  if (session.payment_link) {
    const url = await paymentLinkUrl(stripe, session.payment_link, input.customerEmail ?? null);
    if (url) return { kind: "redirect", url, via: "payment_link", total };
  }

  const cancel = httpsUrl(session.cancel_url);
  if (cancel) return { kind: "redirect", url: cancel.toString(), via: "cancel_url", total };
  return { kind: "unavailable" };
}
