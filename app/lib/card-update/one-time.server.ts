import { and, eq } from "drizzle-orm";
import { redirect } from "react-router";
import type Stripe from "stripe";

import { accounts, getDb, stripeConnections } from "~/db";
import { DEMO_ACCOUNT_ID_PREFIX } from "~/lib/constants";
import {
  type CheckoutDestination,
  resolveCheckoutDestination,
} from "~/lib/card-update/checkout-destination";
import { payViewFor } from "~/lib/card-update/payment-intent-state";
import type { CardUpdateTarget, ConnectionCandidate } from "~/lib/card-update/target.server";
import { KIND_CHECKOUT } from "~/lib/recovery/payment-kind";
import { refreshPublishableKey } from "~/lib/stripe-app/tokens.server";
import { reachConnection } from "~/lib/stripe/connection-client";
import { senderNameOrAccountName } from "~/lib/stripe/connections.server";
import { stripeErrorSummary } from "~/lib/billing/stripe-invoice";
import { logEvent } from "@dustinedwards/site-runtime/log";

// /p/:token for a failed ONE-TIME payment (failed_payments.kind "checkout" or "payment"; stripe_invoice_id holds the
// PaymentIntent id, there is no invoice, and the customer may be a guest). Foxhound charges nothing for either: the
// customer pays on Stripe's own surfaces or through Stripe.js, and Stripe's payment_intent.succeeded records the
// recovery. Every Stripe call is on the connected account, and a Stripe error object is never logged (it can carry
// context): a page that cannot be offered logs why in a word, with Stripe's error type and code when it has one.

export type OneTimeState =
  /** kind checkout: one button back to where the payment can be finished. */
  | {
      state: "finish";
      amountCents: number;
      currency: string;
      merchantName: string | null;
      /** The button was pressed and the payment page could not be opened. */
      openFailed?: true;
    }
  /** kind payment: the Payment Element for the original PaymentIntent, in Stripe's deferred mode (no client secret). */
  | {
      state: "pay";
      amountCents: number;
      currency: string;
      merchantName: string | null;
      publishableKey: string;
      /** How the Element is made, read off the PaymentIntent so what it collects matches what confirming it takes. */
      elements: PayElementsOptions;
      declined: boolean;
    }
  /** Back from Stripe.js with the payment made. */
  | { state: "paid" }
  | { state: "processing" }
  /** Already paid before this visit: the page's existing "nothing to do" state. */
  | { state: "resolved" }
  | { state: "canceled"; merchantName: string | null }
  | { state: "unavailable"; merchantName: string | null };

/** A one-time target that can be reached: the route has checked the connection and that the row is still active. */
type OneTimeTarget = CardUpdateTarget & { connection: ConnectionCandidate };

interface ConnectionFacts {
  merchantName: string | null;
  publishableKey: string | null;
  stripeAccessToken: string | null;
}

async function readFacts(env: Env, accountId: string, connectionId: string) {
  const [row] = await getDb(env)
    .select({
      merchantName: senderNameOrAccountName(stripeConnections.senderName, accounts.name),
      publishableKey: stripeConnections.stripePublishableKey,
      stripeAccessToken: stripeConnections.stripeAccessToken,
    })
    .from(stripeConnections)
    .innerJoin(accounts, eq(accounts.id, stripeConnections.accountId))
    .where(and(eq(stripeConnections.id, connectionId), eq(stripeConnections.accountId, accountId)))
    .limit(1);
  return row as ConnectionFacts | undefined;
}

/**
 * The merchant's name for the page and the connected account's publishable key. An app install made before the key
 * was kept has none: a token refresh brings it, and the refresh rolls the stored tokens, so the connection is read
 * again for the set to reach Stripe with. A key still missing (or a refresh that fails) leaves it null.
 */
async function connectionFacts(
  env: Env,
  accountId: string,
  connection: ConnectionCandidate,
  needKey: boolean,
): Promise<{
  merchantName: string | null;
  publishableKey: string | null;
  connection: ConnectionCandidate;
}> {
  let facts = await readFacts(env, accountId, connection.id);
  let current = connection;
  if (
    needKey &&
    facts &&
    !facts.publishableKey &&
    connection.kind === "app" &&
    facts.stripeAccessToken
  ) {
    try {
      await refreshPublishableKey(env, {
        stripeUserId: connection.stripeUserId,
        livemode: connection.livemode,
        stripeAccessToken: facts.stripeAccessToken,
      });
    } catch {
      // Never log the error object: it can carry request context.
    }
    facts = (await readFacts(env, accountId, connection.id)) ?? facts;
    current = { ...connection, stripeAccessToken: facts.stripeAccessToken };
  }
  return {
    merchantName: facts?.merchantName ?? null,
    publishableKey: facts?.publishableKey || null,
    connection: current,
  };
}

/** The loader's answer for a one-time payment that is still active. May throw a redirect (the return from Stripe.js). */
export async function oneTimeLoader(
  env: Env,
  request: Request,
  target: OneTimeTarget,
): Promise<OneTimeState> {
  const url = new URL(request.url);
  const returned = url.searchParams.get("returned") === "1";
  const amountCents = target.amountCents ?? 0;
  const currency = target.currency ?? "usd";
  const isCheckout = target.kind === KIND_CHECKOUT;

  const { merchantName, publishableKey, connection } = await connectionFacts(
    env,
    target.accountId,
    target.connection,
    !isCheckout,
  );
  const unavailable = (reason: string, err?: unknown) => {
    logEvent(
      "pay_page_unavailable",
      { reason, kind: target.kind, stripe: err === undefined ? null : stripeErrorSummary(err) },
      { level: "warn" },
    );
    return { state: "unavailable", merchantName } as const;
  };
  const finish = { state: "finish", amountCents, currency, merchantName } as const;
  const intentId = target.invoiceId;
  if (!intentId) return unavailable("no_payment_id");

  if (isCheckout) {
    // THE BUTTON IS A LINK to this page with ?go=1, answered here with a redirect to where the payment can be
    // finished. It is a link and not a form because the way back can be any https address (Stripe's Checkout, a
    // Payment Link, the merchant's own page), and a form may only go where the page's form-action names.
    const go = url.searchParams.get("go") === "1";
    let destination: CheckoutDestination;
    try {
      if (go && target.accountId.startsWith(DEMO_ACCOUNT_ID_PREFIX)) throw new Error("demo");
      destination = await resolveCheckoutDestination({
        stripe: await reachConnection(env, connection),
        paymentIntentId: intentId,
        customerEmail: target.customerEmail,
      });
    } catch {
      // Never log the error object: it can carry request/token context. The button stays, and says so when pressed.
      return go ? { ...finish, openFailed: true } : finish;
    }
    if (destination.kind === "paid") return { state: "resolved" };
    if (destination.kind === "unavailable") return unavailable("no_checkout_destination");
    if (go) throw redirect(destination.url);
    // The session's own total over the amount stored when the payment first failed: it is what the customer is asked for.
    return destination.total ? { ...finish, ...destination.total } : finish;
  }

  try {
    const stripe = await reachConnection(env, connection);
    const intent = await stripe.paymentIntents.retrieve(intentId);
    const { view, declined } = payViewFor(intent.status, returned);
    if (view === "paid" || view === "processing" || view === "resolved") return { state: view };
    if (view === "canceled") return { state: "canceled", merchantName };
    if (!publishableKey) return unavailable("no_publishable_key");
    const elements = elementsOptionsFor(intent);
    if (elements.allowedPaymentMethodTypes.length === 0) return unavailable("no_finishable_method");
    // NO CLIENT SECRET. Stripe gives a Stripe App's OAuth token the PaymentIntent with client_secret null, with
    // payment_intent_read and with payment_intent_write alike (seen live 2026-12-11 on app 1.2.4, after the token
    // rolled). So the page never needs it: the Element runs in deferred mode, the browser makes a ConfirmationToken
    // with the merchant's publishable key, and the action confirms this PaymentIntent with it (confirmOneTimePayment).
    return {
      state: "pay",
      // What confirming this PaymentIntent charges now, which a merchant can change after the first failure.
      amountCents: intent.amount,
      currency: intent.currency,
      merchantName,
      publishableKey,
      elements,
      declined,
    };
  } catch (err) {
    // The Payment Element cannot be mounted without the PaymentIntent.
    return unavailable("stripe_error", err);
  }
}

/**
 * The Payment Element's options in deferred mode (docs.stripe.com/js/elements_object/create_without_intent), from the
 * PaymentIntent it pays. Stripe asks that setupFutureUsage, captureMethod and paymentMethodOptions "match" the Intent
 * confirmed, so they are copied from it; amount is what is shown (Apple Pay, Google Pay, buy now pay later). Endive
 * Stripe.js throws on paymentMethodTypes (docs.stripe.com/changelog/endive/2026-09-30/remove-elements-deferred-intent-payment-method-types),
 * so the list is allowedPaymentMethodTypes: the PaymentIntent's own types, kept to those this page can finish.
 */
export interface PayElementsOptions {
  amount: number;
  currency: string;
  allowedPaymentMethodTypes: string[];
  /** automatic, automatic_async or manual, as on the PaymentIntent. */
  captureMethod?: string;
  /** off_session or on_session, as on the PaymentIntent. */
  setupFutureUsage?: string;
  paymentMethodOptions?: Record<string, { setup_future_usage: string }>;
}

/**
 * The types this page can finish: confirmed with use_stripe_sdk false, each one either needs nothing more or sends
 * the customer to a page (next_action redirect_to_url; Stripe's "redirect" payment methods). A voucher, a bank
 * transfer, a QR code or microdeposits would leave the customer with nothing to do here, so they are not offered.
 */
const FINISHABLE_TYPES: ReadonlySet<string> = new Set([
  "card",
  "link",
  "klarna",
  "affirm",
  "afterpay_clearpay",
  "amazon_pay",
  "paypal",
  "revolut_pay",
  "ideal",
  "bancontact",
  "eps",
  "p24",
]);

export function elementsOptionsFor(intent: Stripe.PaymentIntent): PayElementsOptions {
  const options: PayElementsOptions = {
    amount: intent.amount,
    currency: intent.currency,
    allowedPaymentMethodTypes: intent.payment_method_types.filter((t) => FINISHABLE_TYPES.has(t)),
  };
  if (intent.capture_method) options.captureMethod = intent.capture_method;
  if (intent.setup_future_usage) options.setupFutureUsage = intent.setup_future_usage;
  const perType: Record<string, { setup_future_usage: string }> = {};
  for (const [type, value] of Object.entries(intent.payment_method_options ?? {})) {
    const usage = (value as { setup_future_usage?: unknown } | null)?.setup_future_usage;
    if (typeof usage === "string" && FINISHABLE_TYPES.has(type)) {
      perType[type] = { setup_future_usage: usage };
    }
  }
  if (Object.keys(perType).length > 0) options.paymentMethodOptions = perType;
  return options;
}

/** What pressing Pay comes to: a page to send the customer to, or a message for the form. */
export type PayOutcome =
  | { kind: "redirect"; url: string }
  | { kind: "error"; message: string; status: number };

/** A ConfirmationToken id as Stripe.js makes it (docs.stripe.com/api/confirmation_tokens/object). */
const CONFIRMATION_TOKEN_SHAPE = /^ctoken_[A-Za-z0-9]{1,200}$/;
const PAY_FAILED = "We could not process your payment. Please try again.";
const PAY_DECLINED =
  "Your payment did not go through. Check your details or try another payment method.";
const PAY_METHOD_UNSUPPORTED =
  "This payment method can't be finished here. Please choose another one.";

/**
 * Pay the failed one-time PaymentIntent (kind payment) with what the customer entered. The browser sends a
 * ConfirmationToken it made with the merchant's publishable key (docs.stripe.com/payments/finalize-payments-on-the-server);
 * this confirms the SAME PaymentIntent with it on the merchant's account, so the merchant's own systems see that
 * payment succeed. use_stripe_sdk is false so a step the customer must take (3D Secure, a bank's page) comes back as
 * next_action.redirect_to_url, which needs no client secret (proven 2026-12-11 in test mode: requires_action with a
 * redirect_to_url on hooks.stripe.com). Stripe sends the customer back to `pageUrl`, whose loader reads the live
 * status. Stripe's payment_intent.succeeded records the recovery. A card error's message is Stripe's own words for
 * the customer; any other error is logged by type and code only.
 */
export async function payOneTimePayment(
  env: Env,
  target: OneTimeTarget,
  confirmationToken: string,
  pageUrl: string,
): Promise<PayOutcome> {
  const intentId = target.invoiceId;
  if (!CONFIRMATION_TOKEN_SHAPE.test(confirmationToken) || !intentId) {
    return { kind: "error", message: PAY_FAILED, status: 400 };
  }
  if (target.accountId.startsWith(DEMO_ACCOUNT_ID_PREFIX)) {
    return { kind: "error", message: PAY_FAILED, status: 400 };
  }
  let intent: Awaited<ReturnType<Stripe["paymentIntents"]["confirm"]>>;
  try {
    const stripe = await reachConnection(env, target.connection);
    intent = await stripe.paymentIntents.confirm(intentId, {
      confirmation_token: confirmationToken,
      return_url: pageUrl,
      use_stripe_sdk: false,
    });
  } catch (err) {
    if (isCardError(err))
      return { kind: "error", message: err.message || PAY_DECLINED, status: 402 };
    logEvent(
      "pay_confirm_failed",
      { kind: target.kind, stripe: stripeErrorSummary(err) },
      { level: "warn" },
    );
    return { kind: "error", message: PAY_FAILED, status: 502 };
  }
  if (intent.status === "requires_action") {
    const next = intent.next_action?.redirect_to_url?.url;
    if (next && next.startsWith("https://")) return { kind: "redirect", url: next };
    logEvent(
      "pay_confirm_unsupported_action",
      { kind: target.kind, action: intent.next_action?.type ?? null },
      { level: "warn" },
    );
    return { kind: "error", message: PAY_METHOD_UNSUPPORTED, status: 409 };
  }
  if (intent.status === "requires_payment_method") {
    return { kind: "error", message: PAY_DECLINED, status: 402 };
  }
  // Succeeded, processing or waiting on capture: the page's loader reads which and says so.
  return { kind: "redirect", url: `${pageUrl}?returned=1` };
}

/** Stripe's error for a refused card, whose message is written for the customer. */
function isCardError(err: unknown): err is { message?: string } {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { type?: unknown }).type === "StripeCardError"
  );
}
