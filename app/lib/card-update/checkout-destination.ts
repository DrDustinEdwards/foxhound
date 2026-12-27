import type Stripe from "stripe";

// Where a customer whose one-time Checkout or Payment Link payment failed goes to pay, on the merchant's own Stripe
// account (failed_payments.stripe_invoice_id holds the PaymentIntent id). Foxhound charges nothing:
// payment_intent.succeeded records the recovery.

export type CheckoutDestination =
  /** The PaymentIntent succeeded or its session is complete. */
  | { kind: "paid" }
  /** `total` is what the session asks for now, when Stripe gives it. */
  | {
      kind: "redirect";
      url: string;
      via: "session" | "recovery" | "payment_link" | "cancel_url";
      total?: { amountCents: number; currency: string };
    }
  /** The page says to contact the merchant. */
  | { kind: "unavailable" };

/** https only, so a merchant's cancel_url cannot redirect to a script or a plain-text page. */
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
 * With the email prefilled when known (`prefilled_email`; docs.stripe.com/payment-links/customize).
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
 * In order: the open session, its unexpired recovery URL, its Payment Link, the merchant's cancel_url, else nothing.
 * A succeeded PaymentIntent or complete session is "paid" first. `now` is epoch ms. Stripe errors propagate; never log
 * them.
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
