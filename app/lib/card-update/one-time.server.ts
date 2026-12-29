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
import { storePayUrlOf } from "~/lib/webhooks/store-order";
import { logEvent } from "@dustinedwards/site-runtime/log";

// /p/:token for a failed one-time payment (kind "checkout" or "payment"; stripe_invoice_id holds the PaymentIntent id,
// and the customer may be a guest). payment_intent.succeeded records the recovery. Never log a Stripe error object (it
// can carry request context), only its type and code.

export type OneTimeState =
  /** kind checkout. */
  | {
      state: "finish";
      amountCents: number;
      currency: string;
      merchantName: string | null;
      /** The button was pressed and the payment page could not be opened. */
      openFailed?: true;
    }
  /** kind payment: the Payment Element in Stripe's deferred mode (no client secret). */
  | {
      state: "pay";
      amountCents: number;
      currency: string;
      merchantName: string | null;
      publishableKey: string;
      /** Read off the PaymentIntent, so what the Element collects matches what confirming takes. */
      elements: PayElementsOptions;
      declined: boolean;
    }
  /** Back from paying on this page. */
  | { state: "paid" }
  | { state: "processing" }
  /** Paid before this visit. */
  | { state: "resolved" }
  | { state: "canceled"; merchantName: string | null }
  | { state: "unavailable"; merchantName: string | null };

/** The route has checked the connection and that the row is active. */
type OneTimeTarget = CardUpdateTarget & { connection: ConnectionCandidate };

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
  return row;
}

/**
 * An install made before the publishable key was kept gets it from a token refresh, which rolls the stored tokens, so
 * the connection is read again.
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

/** May throw a redirect (a checkout's ?go=1). */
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
    // THE BUTTON IS A LINK to this page with ?go=1, answered with a redirect: the way back can be any https address,
    // and a form may only go where the page's form-action names.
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
    // A store's order is paid on the store, which completes it and keeps the new card. THE SAME LINK as a checkout.
    const storePage = storePayUrlOf(intent);
    if (storePage) {
      if (url.searchParams.get("go") !== "1") return finish;
      if (target.accountId.startsWith(DEMO_ACCOUNT_ID_PREFIX))
        return { ...finish, openFailed: true };
      throw redirect(storePage);
    }
    if (!publishableKey) return unavailable("no_publishable_key");
    const elements = elementsOptionsFor(intent);
    if (elements.allowedPaymentMethodTypes.length === 0) return unavailable("no_finishable_method");
    // No client secret: Stripe returns client_secret null to a Stripe App's OAuth token (seen live 2026-12-11), so
    // the Element runs in deferred mode and the action confirms with a ConfirmationToken (payOneTimePayment).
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
    if (err instanceof Response) throw err;
    // The Payment Element cannot be mounted without the PaymentIntent.
    return unavailable("stripe_error", err);
  }
}

/**
 * The Payment Element's options in deferred mode (docs.stripe.com/js/elements_object/create_without_intent), copied
 * from the PaymentIntent, which Stripe asks them to "match". Endive Stripe.js throws on paymentMethodTypes
 * (docs.stripe.com/changelog/endive/2026-09-30/remove-elements-deferred-intent-payment-method-types), so the types go
 * in allowedPaymentMethodTypes, kept to those this page can finish.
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
 * The types that, confirmed with use_stripe_sdk false, need nothing more or send the customer to a page
 * (next_action redirect_to_url). A voucher, bank transfer, QR code or microdeposits would leave nothing to do here.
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
type PayOutcome =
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
 * Confirm the SAME failed PaymentIntent with the browser's ConfirmationToken
 * (docs.stripe.com/payments/finalize-payments-on-the-server), so the merchant's own systems see that payment succeed.
 * use_stripe_sdk false makes a step such as 3D Secure come back as next_action.redirect_to_url, which needs no client
 * secret (seen in test mode 2026-12-11); Stripe then returns the customer to `pageUrl`. A card error's message is
 * Stripe's words for the customer; any other error is logged by type and code only.
 */
export async function payOneTimePayment(
  env: Env,
  target: OneTimeTarget,
  confirmationToken: string,
  pageUrl: string,
): Promise<PayOutcome> {
  const intentId = target.invoiceId;
  // A demo account never reaches Stripe.
  if (
    !CONFIRMATION_TOKEN_SHAPE.test(confirmationToken) ||
    !intentId ||
    target.accountId.startsWith(DEMO_ACCOUNT_ID_PREFIX)
  ) {
    return { kind: "error", message: PAY_FAILED, status: 400 };
  }
  let intent: Stripe.PaymentIntent;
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
