import { and, eq } from "drizzle-orm";
import { data, redirect } from "react-router";

import { accounts, getDb, stripeConnections } from "~/db";
import { DEMO_ACCOUNT_ID_PREFIX } from "~/lib/constants";
import { resolveCheckoutDestination } from "~/lib/card-update/checkout-destination";
import { payViewFor } from "~/lib/card-update/payment-intent-state";
import type { CardUpdateTarget, ConnectionCandidate } from "~/lib/card-update/target.server";
import { KIND_CHECKOUT } from "~/lib/recovery/payment-kind";
import { refreshPublishableKey } from "~/lib/stripe-app/tokens.server";
import { reachConnection } from "~/lib/stripe/connection-client";
import { senderNameOrAccountName } from "~/lib/stripe/connections.server";

// /p/:token for a failed ONE-TIME payment (failed_payments.kind "checkout" or "payment"; stripe_invoice_id holds the
// PaymentIntent id, there is no invoice, and the customer may be a guest). Foxhound charges nothing for either: the
// customer pays on Stripe's own surfaces or through Stripe.js, and Stripe's payment_intent.succeeded records the
// recovery. Every Stripe call is on the connected account, and a Stripe error is never logged (it can carry context).

export type OneTimeState =
  /** kind checkout: one button back to where the payment can be finished. */
  | { state: "finish"; amountCents: number; currency: string; merchantName: string | null }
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
export type OneTimeTarget = CardUpdateTarget & { connection: ConnectionCandidate };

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
  token: string,
  target: OneTimeTarget,
): Promise<OneTimeState> {
  const url = new URL(request.url);
  // Stripe.js returns the customer with the PaymentIntent's client secret in the query. It is dropped here, so it
  // is never left in the address bar, history or a Referer; `returned` stands in for it.
  if (url.searchParams.has("payment_intent_client_secret")) {
    throw redirect(`/p/${token}?returned=1`);
  }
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
  const unavailable = { state: "unavailable", merchantName } as const;
  const finish = { state: "finish", amountCents, currency, merchantName } as const;
  const intentId = target.invoiceId;
  if (!intentId) return unavailable;

  try {
    const stripe = await reachConnection(env, connection);
    if (isCheckout) {
      const destination = await resolveCheckoutDestination({
        stripe,
        paymentIntentId: intentId,
        customerEmail: target.customerEmail,
      });
      if (destination.kind === "paid") return { state: "resolved" };
      if (destination.kind === "unavailable") return unavailable;
      return finish;
    }

    const intent = await stripe.paymentIntents.retrieve(intentId);
    const { view, declined } = payViewFor(intent.status, returned);
    if (view === "paid" || view === "processing" || view === "resolved") return { state: view };
    if (view === "canceled") return { state: "canceled", merchantName };
    if (!publishableKey || !intent.client_secret) return unavailable;
    return {
      state: "pay",
      amountCents,
      currency,
      merchantName,
      publishableKey,
      clientSecret: intent.client_secret,
      declined,
    };
  } catch {
    // Never log the error object: it can carry request/token context. A checkout's button tries again on the POST
    // and says so if it cannot; the Payment Element cannot be mounted without the PaymentIntent.
    return isCheckout ? finish : unavailable;
  }
}

/** The POST for a one-time payment: only a checkout has one (the button back to where it can be paid). */
export async function oneTimeAction(env: Env, token: string, target: OneTimeTarget) {
  if (target.accountId.startsWith(DEMO_ACCOUNT_ID_PREFIX)) {
    return data({ error: "This link is not available on a demo account." }, { status: 400 });
  }
  if (target.kind !== KIND_CHECKOUT || !target.invoiceId) {
    return data({ error: "Use the payment form on this page." }, { status: 400 });
  }
  try {
    const destination = await resolveCheckoutDestination({
      stripe: await reachConnection(env, target.connection),
      paymentIntentId: target.invoiceId,
      customerEmail: target.customerEmail,
    });
    if (destination.kind === "redirect") return redirect(destination.url);
    // Paid, or no way back: the page itself says which.
    return redirect(`/p/${token}`);
  } catch {
    // Never log the error object: it can carry request/token context.
    return data({ error: "Could not open the payment page. Please try again." }, { status: 502 });
  }
}
