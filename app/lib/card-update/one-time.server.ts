import { and, eq } from "drizzle-orm";
import { redirect } from "react-router";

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
  /** kind payment: the Payment Element on the original PaymentIntent. `clientSecret` goes to this page and nowhere else. */
  | {
      state: "pay";
      amountCents: number;
      currency: string;
      merchantName: string | null;
      publishableKey: string;
      clientSecret: string;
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
    // Seen live 2026-12-11: an install whose key may only read PaymentIntents (payment_intent_read) got an open
    // PaymentIntent back with no client_secret. The manifest asks for payment_intent_write from 1.2.3 on; that it
    // returns the secret is still to be proven on an install of that version. Foxhound itself writes nothing.
    if (!intent.client_secret) return unavailable("no_client_secret");
    return {
      state: "pay",
      // What confirming this PaymentIntent charges now, which a merchant can change after the first failure.
      amountCents: intent.amount,
      currency: intent.currency,
      merchantName,
      publishableKey,
      clientSecret: intent.client_secret,
      declined,
    };
  } catch (err) {
    // The Payment Element cannot be mounted without the PaymentIntent.
    return unavailable("stripe_error", err);
  }
}
