import type Stripe from "stripe";

import {
  WINBACK_SEQUENCE_METADATA_KEY,
  WINBACK_STEP_METADATA_KEY,
} from "~/lib/recovery/winback-metadata";
import { readWinbackOffer, type WinbackRefusal } from "~/lib/recovery/winback-offer";
import { HOUR_MS } from "~/lib/constants";
import {
  assertSessionBelongsToAccount,
  createSetupCheckoutSession,
  setupSessionPaymentMethod,
} from "~/lib/billing/platform-customer";
import { asId } from "~/lib/stripe/ids";

// Card-update payment-method collection: billing setup's Stripe-hosted Checkout Session in `setup` mode
// (app/lib/billing/platform-customer.ts), but on the CONNECTED account, for the merchant's customer.

interface CardUpdateSession {
  url: string;
}

/**
 * The customer's billing currency, for a setup session with no failed payment
 * to take one from. A customer never billed has none: usd then, which still
 * saves a card that later charges in any currency.
 */
async function customerCurrency(stripe: Stripe, customerId: string): Promise<string> {
  const customer = await stripe.customers.retrieve(customerId);
  return ("deleted" in customer && customer.deleted ? null : customer.currency) ?? "usd";
}

/** A Stripe-hosted Checkout Session in `setup` mode on the connected account, so Foxhound never touches card data. */
export async function createCardUpdateSession(input: {
  /** The connected account's client (reachConnection). */
  stripe: Stripe;
  customerId: string;
  /** The link's own row (failed payment or alert id), checked on return. */
  linkRef: string;
  /** The failed payment's currency; absent in alert mode, where nothing failed. */
  currency?: string;
  successUrl: string;
  cancelUrl: string;
}): Promise<CardUpdateSession> {
  const { stripe } = input;
  return createSetupCheckoutSession(stripe, {
    customerId: input.customerId,
    clientReferenceId: input.linkRef,
    currency: input.currency ?? (await customerCurrency(stripe, input.customerId)),
    successUrl: input.successUrl,
    cancelUrl: input.cancelUrl,
  });
}

type FinalizeCardUpdateResult =
  | { ok: true; paymentMethodId: string }
  | { ok: false; error?: string };

/**
 * Called on the success_url return: retrieves the completed setup session and
 * sets the collected payment method as the customer's default, and the
 * subscription's default if one is known, so later charges use the new card.
 *
 * session_id comes from the URL, so the session must be the one THIS link made:
 * setup mode, this link's reference, this link's customer.
 */
export async function finalizeCardUpdateSession(input: {
  /** The connected account's client (reachConnection). */
  stripe: Stripe;
  sessionId: string;
  /** The link's customer and reference, as passed to createCardUpdateSession. */
  customerId: string;
  linkRef: string;
  subscriptionId?: string | null;
  /** Read for its subscription when `subscriptionId` is not known. */
  invoiceId?: string | null;
}): Promise<FinalizeCardUpdateResult> {
  const { stripe } = input;
  const session = await stripe.checkout.sessions.retrieve(input.sessionId, {
    expand: ["setup_intent"],
  });
  if (session.mode !== "setup" || session.client_reference_id !== input.linkRef) {
    return { ok: false, error: "setup session was not made for this link" };
  }
  const owned = assertSessionBelongsToAccount(session, input.customerId);
  if (!owned.ok) return owned;
  if (session.status !== "complete") {
    return { ok: false, error: "setup session not complete" };
  }
  const paymentMethodId = setupSessionPaymentMethod(session);
  if (!paymentMethodId) {
    return { ok: false, error: "no payment method attached to setup intent" };
  }
  await stripe.customers.update(owned.customerId, {
    invoice_settings: { default_payment_method: paymentMethodId },
  });
  // A subscription's own default card outranks the customer's, so a retry would
  // still charge the declined card unless the subscription moves too.
  let subscriptionId = input.subscriptionId ?? null;
  if (!subscriptionId && input.invoiceId) {
    const invoice = await stripe.invoices.retrieve(input.invoiceId);
    subscriptionId = asId(invoice.parent?.subscription_details?.subscription);
  }
  if (subscriptionId) {
    await stripe.subscriptions.update(subscriptionId, {
      default_payment_method: paymentMethodId,
    });
  }
  return { ok: true, paymentMethodId };
}

/**
 * Create the Checkout Session on the CONNECTED account. Foxhound creates no
 * subscription of its own; Stripe does, on the merchant's account, when the
 * customer completes the session. What the ended subscription allows is read
 * again first (winback-offer.ts), so an old email never sells what the merchant
 * no longer does.
 */
export async function createResubscribeSession(input: {
  /** The connected account's client (reachConnection). */
  stripe: Stripe;
  customerId: string;
  subscriptionId: string;
  winBackSequenceId: string;
  winBackStepNumber: number;
  successUrl: string;
  cancelUrl: string;
}): Promise<({ ok: true } & CardUpdateSession) | { ok: false; refusal: WinbackRefusal }> {
  const { stripe } = input;
  const read = await readWinbackOffer(stripe, input.subscriptionId);
  if (!read.ok) return read;
  const { offer } = read;
  // The session and the subscription it creates both carry the sequence, so the webhook can tie either back.
  const metadata = {
    [WINBACK_SEQUENCE_METADATA_KEY]: input.winBackSequenceId,
    [WINBACK_STEP_METADATA_KEY]: String(input.winBackStepNumber),
  };
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: input.customerId,
    line_items: offer.lineItems,
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    // The page is read once, so it stays open for a short time only.
    expires_at: Math.floor((Date.now() + HOUR_MS) / 1000),
    metadata,
    subscription_data: {
      metadata: { ...offer.metadata, ...metadata },
      ...(offer.description ? { description: offer.description } : {}),
    },
  });
  if (!session.url) {
    throw new Error("stripe checkout session create returned no url");
  }
  return { ok: true, url: session.url };
}
