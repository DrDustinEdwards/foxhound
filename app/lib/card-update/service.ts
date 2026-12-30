import { sha256Hex } from "@dustinedwards/site-runtime/encoding";
import type Stripe from "stripe";

import {
  WINBACK_SEQUENCE_METADATA_KEY,
  WINBACK_STEP_METADATA_KEY,
} from "~/lib/recovery/winback-metadata";
import { readWinbackOffer, type WinbackRefusal } from "~/lib/recovery/winback-offer";
import { HOUR_MS, MINUTE_MS } from "~/lib/constants";
import {
  assertSessionBelongsToAccount,
  createSetupCheckoutSession,
  setupSessionPaymentMethod,
} from "~/lib/billing/platform-customer";
import { asId } from "~/lib/stripe/ids";

// Stripe-hosted `setup` and resubscribe Checkout Sessions on the CONNECTED account, for the merchant's customer.

interface CardUpdateSession {
  url: string;
}

/** A customer never billed has no currency: usd still saves a card that later charges in any currency. */
async function customerCurrency(stripe: Stripe, customerId: string): Promise<string> {
  const customer = await stripe.customers.retrieve(customerId);
  return ("deleted" in customer && customer.deleted ? null : customer.currency) ?? "usd";
}

/** So Foxhound never touches card data. */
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
 * The success_url return: makes the new card the customer's and subscription's default. session_id comes from the URL,
 * so the session must be the one THIS link made: setup mode, this link's reference, this link's customer.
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
  // A subscription's default card outranks the customer's, so move it too or a retry charges the declined card.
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

const CLICK_WINDOW_MS = 10 * MINUTE_MS;

/**
 * Stripe creates the subscription on the merchant's account when the session completes. What the ended one allows is
 * re-read first (winback-offer.ts), so an old email never sells what the merchant no longer does.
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
  // Both carry the sequence, so the webhook can tie either back.
  const metadata = {
    [WINBACK_SEQUENCE_METADATA_KEY]: input.winBackSequenceId,
    [WINBACK_STEP_METADATA_KEY]: String(input.winBackStepNumber),
  };
  // Clicks within one window ask Stripe for the same session, so a double click cannot open two and sell the plan twice.
  const window = Math.ceil(Date.now() / CLICK_WINDOW_MS) * CLICK_WINDOW_MS;
  const params: Stripe.Checkout.SessionCreateParams = {
    mode: "subscription",
    customer: input.customerId,
    line_items: offer.lineItems,
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    // The offer is read once, so the session stays open briefly.
    expires_at: (window + HOUR_MS) / 1000,
    metadata,
    subscription_data: {
      metadata: { ...offer.metadata, ...metadata },
      ...(offer.description ? { description: offer.description } : {}),
    },
  };
  // Of everything asked for, since Stripe refuses a reused key whose request differs (docs.stripe.com/api/idempotent_requests).
  const session = await stripe.checkout.sessions.create(params, {
    idempotencyKey: `winback-checkout:${await sha256Hex(JSON.stringify(params))}`,
  });
  if (!session.url) {
    throw new Error("stripe checkout session create returned no url");
  }
  return { ok: true, url: session.url };
}
