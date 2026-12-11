import type Stripe from "stripe";

import {
  WINBACK_SEQUENCE_METADATA_KEY,
  WINBACK_STEP_METADATA_KEY,
} from "~/lib/recovery/winback-metadata";
import {
  assertSessionBelongsToAccount,
  createSetupCheckoutSession,
  setupSessionPaymentMethod,
} from "~/lib/billing/platform-customer";
import { asId } from "~/lib/stripe/ids";

// Card-update payment-method collection (PRICING.md
// card_update: "payment method updated through a Foxhound link/page"). Mirrors
// billing-setup's Stripe-hosted Checkout Session in `setup` mode
// (app/lib/billing/platform-customer.ts), but scoped to the CONNECTED account
// (the merchant's own Stripe, through the connection's stored credential)
// instead of Foxhound's platform account: this collects a payment method for
// the merchant's customer, not for Foxhound's own billing.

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

/**
 * A Stripe-hosted Checkout Session in `setup` mode on the connected account:
 * collects a payment method for the given customer without us ever touching
 * card data or the merchant's Stripe secret key.
 */
export async function createCardUpdateSession(input: {
  /** The connected account's client (reachConnection). */
  stripe: Stripe;
  customerId: string;
  /** The link's own row (failed payment or alert id), checked on return. */
  linkRef: string;
  /**
   * The failed payment's currency; absent in alert mode, where nothing failed.
   */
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

interface FinalizeCardUpdateResult {
  ok: boolean;
  error?: string;
}

/**
 * Called on the success_url return: retrieves the completed setup session and
 * sets the collected payment method as the customer's default, and the
 * subscription's default if one is known, so the next recovery retry uses the
 * new card.
 *
 * session_id comes from the URL, so the session must be the one THIS link made:
 * setup mode, this link's reference, this link's customer.
 */
export async function finalizeCardUpdateSession(input: {
  /** The connected account's client (reachConnection). */
  stripe: Stripe;
  sessionId: string;
  /**
   * The link's customer and reference, as passed to createCardUpdateSession.
   */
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
  return { ok: true };
}

interface ResubscribePlan {
  priceId: string;
  quantity: number;
}

/** Read the canceled subscription's price back off Stripe. */
async function loadResubscribePlan(input: {
  /** The connected account's client (reachConnection). */
  stripe: Stripe;
  subscriptionId: string;
}): Promise<ResubscribePlan | null> {
  const { stripe } = input;
  const subscription = await stripe.subscriptions.retrieve(input.subscriptionId);
  const item = subscription.items?.data?.[0];
  const priceId = typeof item?.price === "object" ? item.price?.id : undefined;
  if (!priceId) return null;
  return { priceId, quantity: item?.quantity ?? 1 };
}

/**
 * Create the Checkout Session on the CONNECTED account. Foxhound creates no
 * subscription of its own; Stripe does, on the merchant's account, when the
 * customer completes the session.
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
}): Promise<CardUpdateSession | null> {
  const plan = await loadResubscribePlan({
    stripe: input.stripe,
    subscriptionId: input.subscriptionId,
  });
  if (!plan) return null;
  const { stripe } = input;
  // The session and the subscription it creates both carry the sequence, so the webhook can tie either back.
  const metadata = {
    [WINBACK_SEQUENCE_METADATA_KEY]: input.winBackSequenceId,
    [WINBACK_STEP_METADATA_KEY]: String(input.winBackStepNumber),
  };
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: input.customerId,
    line_items: [{ price: plan.priceId, quantity: plan.quantity }],
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    metadata,
    subscription_data: { metadata },
  });
  if (!session.url) {
    throw new Error("stripe checkout session create returned no url");
  }
  return { url: session.url };
}
