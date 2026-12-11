import { PRIVATE_PAGE_HEADERS } from "@dustinedwards/site-runtime/edge-cache";
import { Alert, Banner } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { ButtonLink } from "capsomer/react/link";
import type { ReactNode } from "react";
import { data, Form, redirect, useNavigation } from "react-router";

import "capsomer/banner.css";
import "capsomer/button.css";
import "capsomer/panel.css";
import "~/site-header.css";

import { Header } from "~/components/header";
import { oneTimeContent, type OneTimeViewState } from "~/components/one-time-payment";
import { Wordmark } from "~/components/wordmark";
import { getDb } from "~/db";
import { buildCardUpdateSignal, hasCardUpdateSignal } from "~/lib/card-update/signal";
import {
  createCardUpdateSession,
  createResubscribeSession,
  finalizeCardUpdateSession,
} from "~/lib/card-update/service";
import { oneTimeLoader, payOneTimePayment } from "~/lib/card-update/one-time.server";
import { verifyCardUpdateToken } from "~/lib/card-update/token";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { retryOnUpdatedCard } from "~/lib/cron/recovery-tick";
import { DEMO_ACCOUNT_ID_PREFIX } from "~/lib/constants";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import {
  KIND_HAND_PAID_INVOICE,
  KIND_PAYMENT,
  isOneTimePayment,
} from "~/lib/recovery/payment-kind";
import { isWinbackResubscribable } from "~/lib/recovery/winback";
import {
  hostedInvoiceUrl,
  loadResubscribeTarget,
  resolveTarget,
} from "~/lib/card-update/target.server";
import { isWithinRateLimit } from "~/lib/http/rate-limit";
import {
  RATE_LIMIT_PAY_ATTEMPT,
  RATE_LIMIT_PAY_ATTEMPT_DAILY,
} from "~/lib/http/rate-limit-buckets";
import { canReachConnection, reachConnection } from "~/lib/stripe/connection-client";

import type { Route } from "./+types/card-update";
import "~/auth.css";

export const handle = { hydrate: true, privatePage: true };

// Per-recipient, token-bearing, and it resolves to a specific failed payment and a Stripe Checkout session, so it is never cacheable by a shared intermediary (see the same note on unsubscribe.tsx).
export const headers = () => PRIVATE_PAGE_HEADERS;

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: `${tabTitle(loaderData)} - Foxhound` }];
}

// Hosted no-login card-update page. The token is HMAC-signed and stateless (app/lib/card-update/token.ts, as the /e/* engagement token); verified before anything else runs, so a tampered or expired link renders a clean state, never a stack trace. Payment-method collection is a Stripe-hosted Checkout Session in `setup` mode on the CONNECTED account (the merchant's own Stripe, through the connection's stored credential, OAuth or app install, never the platform key, never logged). On a successful return, records the card_update attribution signal that resolveRecoveryAttribution (app/lib/webhooks/lookups.ts, called from recovery-handlers.ts) reads.

type LoaderState =
  | { state: "invalid" }
  | { state: "resolved" }
  | { state: "setup_failed" }
  // `amountCents`/`currency` are ABSENT in alert mode: nothing has failed, so there is no amount to name and the subtitle is omitted. Every other string on the page is unchanged between the two modes.
  // `payInvoice` is the hand-paid invoice's mode: the one button opens Stripe's own page for paying that invoice, and no card is collected here.
  // `openFailed`: that button was pressed and the invoice's page could not be opened.
  | {
      state: "ready";
      amountCents?: number;
      currency?: string;
      payInvoice?: boolean;
      openFailed?: boolean;
    }
  | { state: "done" }
  // RESUBSCRIBE MODE: a separate set of states, because nothing has failed and no card is being collected: the customer canceled, and the one button restarts the subscription on Stripe.
  | { state: "resubscribe"; planName: string | null }
  | { state: "handled" }
  | { state: "resubscribed" }
  // A failed ONE-TIME payment (a Checkout or Payment Link payment, or any other PaymentIntent): nothing is charged here except by the customer pressing Pay, whose ConfirmationToken the action confirms the PaymentIntent with (app/lib/card-update/one-time.server.ts).
  | OneTimeViewState;

/** The tab's title: each state's own heading, and "Update payment method" where a card is asked for. */
function tabTitle(loaded: LoaderState | undefined): string {
  switch (loaded?.state) {
    case "invalid":
      return "Link not found";
    case "resolved":
    case "handled":
      return "Nothing to do here";
    case "done":
      return "Payment method updated";
    case "resubscribe":
      return "Reactivate your subscription";
    case "resubscribed":
      return "Welcome back";
    case "finish":
    case "pay":
      return "Finish your payment";
    case "paid":
      return "Payment received";
    case "processing":
      return "Payment processing";
    case "canceled":
      return "Nothing to pay here";
    case "unavailable":
      return "This payment can't be finished here";
    case "ready":
      return loaded.payInvoice ? "Pay your invoice" : "Update payment method";
    default:
      return "Update payment method";
  }
}

/** RESUBSCRIBE MODE's loader. Renders one of three states and reads nothing it does not render: no Stripe call happens here, because the Checkout Session is created on the CLICK and not on the render. */
async function resubscribeLoader(
  env: Env,
  request: Request,
  sequenceId: string,
  accountId: string,
) {
  const target = await loadResubscribeTarget(env, sequenceId, accountId);
  if (!target || !canReachConnection(target.connection)) {
    return data<LoaderState>({ state: "invalid" });
  }
  if (!isWinbackResubscribable(target.status)) {
    return data<LoaderState>({ state: "handled" });
  }
  // Stripe returns the customer here after a completed session. Foxhound writes NOTHING on this return: the reactivation is keyed off the metadata on the session Stripe reports back through the webhook, which is authoritative where a browser redirect is not.
  if (new URL(request.url).searchParams.get("done") === "1") {
    return data<LoaderState>({ state: "resubscribed" });
  }
  return data<LoaderState>({ state: "resubscribe", planName: target.planName });
}

/** RESUBSCRIBE MODE's POST. Creates the Checkout Session on the CONNECTED account and redirects to Stripe. It records no outcome (`winback_reactivated` belongs to the completion, and a click is not a reactivation) and writes no row, because neither `win_back_sequences` nor `win_back_steps` carries a session id column, so THE METADATA IS THE LINK. */
async function resubscribeAction(
  env: Env,
  request: Request,
  input: { token: string; sequenceId: string; accountId: string; stepNumber: number },
) {
  // Demo accounts refuse AT THE STRIPE-CALL GATE. The demo seed's connection carries no usable token, so this would fail anyway; refusing on the id makes the firewall the reason rather than an accident of seed data.
  if (input.accountId.startsWith(DEMO_ACCOUNT_ID_PREFIX)) {
    return data({ error: "This link is not available on a demo account." }, { status: 400 });
  }

  const target = await loadResubscribeTarget(env, input.sequenceId, input.accountId);
  const connection = target?.connection;
  if (!target || !canReachConnection(connection) || !isWinbackResubscribable(target.status)) {
    return data({ error: "This reactivation link is no longer active." }, { status: 400 });
  }

  try {
    const stripe = await reachConnection(env, connection);
    const url = new URL(request.url);
    const session = await createResubscribeSession({
      stripe,
      customerId: target.stripeCustomerId,
      subscriptionId: target.stripeSubscriptionId,
      winBackSequenceId: target.sequenceId,
      winBackStepNumber: input.stepNumber,
      successUrl: `${url.origin}/p/${input.token}?done=1`,
      cancelUrl: `${url.origin}/p/${input.token}`,
    });
    if (!session) {
      return data({ error: "This plan is no longer available." }, { status: 400 });
    }
    return redirect(session.url);
  } catch {
    // Never log the error object: it can carry request/token context.
    return data({ error: "Could not start the reactivation. Please try again." }, { status: 502 });
  }
}

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const token = params.token;
  const payload = token ? await verifyCardUpdateToken(env, token) : null;
  if (!payload) {
    return data<LoaderState>({ state: "invalid" });
  }

  if (payload.winBackSequenceId) {
    return resubscribeLoader(env, request, payload.winBackSequenceId, payload.accountId);
  }

  const target = await resolveTarget(env, payload);
  // Bound here rather than read through the object later: narrowing a property does not survive being copied to another const.
  const connection = target?.connection;
  if (!target || !canReachConnection(connection)) {
    return data<LoaderState>({ state: "invalid" });
  }
  // Stripe returns the customer from a 3D Secure or bank page with the PaymentIntent's client secret in the query. It is dropped before anything
  // else answers, the already-paid page included, so it is never left in the address bar, history or a Referer;
  // `returned` stands in for it.
  if (new URL(request.url).searchParams.has("payment_intent_client_secret")) {
    throw redirect(`/p/${token}?returned=1`);
  }
  const url = new URL(request.url);
  const oneTime = isOneTimePayment(target.kind ?? "");
  if (target.resolved) {
    // A customer who has just paid here is usually back after the webhook recorded the recovery, and is told the
    // payment went through. A row that ended any other way has nothing to thank them for.
    const paidHere = oneTime && target.recovered && url.searchParams.get("returned") === "1";
    return data<LoaderState>({ state: paidHere ? "paid" : "resolved" });
  }

  if (oneTime) {
    return data<LoaderState>(await oneTimeLoader(env, request, { ...target, connection }));
  }

  const sessionId = url.searchParams.get("session_id");
  if (sessionId) {
    try {
      const result = await finalizeCardUpdateSession({
        stripe: await reachConnection(env, connection),
        sessionId,
        customerId: target.stripeCustomerId,
        linkRef: target.linkRef,
        subscriptionId: target.subscriptionId,
        invoiceId: target.invoiceId ?? null,
      });
      if (!result.ok) {
        return data<LoaderState>({ state: "setup_failed" });
      }
      // THE ATTRIBUTION SIGNAL IS RECOVERY MODE ONLY. It writes a recovery_steps row that findAttributionSignals reads as billable `card_update`, and an alert has no failed payment to attribute to. An alert-mode update therefore triggers no retry and records nothing here; the alert's own outcome row is its record.
      if (target.failedPaymentId) {
        const db = getDb(env);
        if (!(await hasCardUpdateSignal(db, target.failedPaymentId))) {
          await buildCardUpdateSignal(db, {
            failedPaymentId: target.failedPaymentId,
            accountId: payload.accountId,
            occurredAt: new Date(),
          });
        }
        // The new card is charged now through the recovery tick's own guarded retry (the path the
        // card updater takes), not on the next scheduled retry, which can be days away while the
        // emails keep saying the payment failed. It never throws; a failed charge leaves the
        // schedule as it was.
        await retryOnUpdatedCard(env, payload.accountId, target.stripeCustomerId);
      }
    } catch {
      // Never log the error object: it can carry request/token context.
      return data<LoaderState>({ state: "setup_failed" });
    }
    // Redirect to the clean URL so a refresh never re-finalizes the same session_id.
    throw redirect(`/p/${token}?done=1`);
  }

  const done = url.searchParams.get("done") === "1";
  if (done) return data<LoaderState>({ state: "done" });
  const ready = {
    state: "ready",
    amountCents: target.amountCents,
    currency: target.currency,
  } as const;
  if (target.kind !== KIND_HAND_PAID_INVOICE) return data<LoaderState>(ready);
  // AN INVOICE THE CUSTOMER PAYS BY HAND: the button is a link to this page with ?go=1, answered with a redirect to
  // Stripe's own page for that invoice, which can be on the merchant's own domain. Why a link and not a form is
  // told at the checkout button in app/lib/card-update/one-time.server.ts.
  if (url.searchParams.get("go") !== "1") return data<LoaderState>({ ...ready, payInvoice: true });
  const hosted = target.invoiceId
    ? await hostedInvoiceUrl(env, connection, target.invoiceId)
    : null;
  if (hosted) throw redirect(hosted);
  return data<LoaderState>({ ...ready, payInvoice: true, openFailed: true });
}

export async function action({ request, params, context }: Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  const token = params.token;
  const payload = token ? await verifyCardUpdateToken(env, token) : null;
  if (!payload) {
    return data({ error: "This link is invalid or has expired." }, { status: 400 });
  }

  if (payload.winBackSequenceId) {
    return resubscribeAction(env, request, {
      token: token as string,
      sequenceId: payload.winBackSequenceId,
      accountId: payload.accountId,
      stepNumber: payload.winBackStepNumber ?? 0,
    });
  }

  const target = await resolveTarget(env, payload);
  const connection = target?.connection;
  if (!target || target.resolved || !canReachConnection(connection)) {
    return data({ error: "This payment method link is no longer active." }, { status: 400 });
  }

  // A one-time payment's Pay: the Payment Element's ConfirmationToken confirms the same PaymentIntent. Capped per
  // failed payment, not per address, so a stolen link cannot be used to test cards from many addresses.
  if (target.kind === KIND_PAYMENT) {
    const attemptKey = target.failedPaymentId ?? target.linkRef;
    const within =
      (await isWithinRateLimit(
        env,
        "pay-attempt",
        attemptKey,
        RATE_LIMIT_PAY_ATTEMPT.max,
        RATE_LIMIT_PAY_ATTEMPT.windowMs,
        { failClosed: true },
      )) &&
      (await isWithinRateLimit(
        env,
        "pay-attempt-day",
        attemptKey,
        RATE_LIMIT_PAY_ATTEMPT_DAILY.max,
        RATE_LIMIT_PAY_ATTEMPT_DAILY.windowMs,
        { failClosed: true },
      ));
    if (!within) {
      return data(
        { error: "Too many tries on this payment. Please try again later." },
        { status: 429 },
      );
    }
    const form = await request.formData();
    const confirmationToken = form.get("confirmation_token");
    const outcome = await payOneTimePayment(
      env,
      { ...target, connection },
      typeof confirmationToken === "string" ? confirmationToken : "",
      `${new URL(request.url).origin}/p/${token}`,
    );
    if (outcome.kind === "redirect") return redirect(outcome.url);
    return data({ error: outcome.message }, { status: outcome.status });
  }

  // Both are links answered by the loader (?go=1), never this form: Foxhound opens no card session for them.
  if (isOneTimePayment(target.kind ?? "") || target.kind === KIND_HAND_PAID_INVOICE) {
    return data({ error: "Use the button on this page." }, { status: 400 });
  }

  try {
    const url = new URL(request.url);
    const session = await createCardUpdateSession({
      stripe: await reachConnection(env, connection),
      customerId: target.stripeCustomerId,
      linkRef: target.linkRef,
      currency: target.currency,
      successUrl: `${url.origin}/p/${token}?session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${url.origin}/p/${token}`,
    });
    return redirect(session.url);
  } catch {
    // Never log the error object: it can carry request/token context.
    return data(
      { error: "Could not start the payment method update. Please try again." },
      { status: 502 },
    );
  }
}

/** The page's frame. The reader is a merchant's customer, so the page leaves AuthShell, whose brand panel pitches Foxhound to merchants. The card is Capsomer's panel through its HTML contract, body only, because the React Panel always draws an h2 header band and this page's one heading must be its h1. */
function CardUpdateFrame({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <main className="fh-card-update">
      <div className="fh-cap" data-cap-site="foxhound" data-family="amber" data-card-update="">
        <section className="cap-panel">
          <div className="cap-panel-body">
            <Wordmark />
            <div className="fh-card-update-head">
              <h1 className="fh-title fh-medium fh-text">{title}</h1>
              {subtitle ? <p className="fh-small fh-quiet">{subtitle}</p> : null}
            </div>
            {children}
          </div>
        </section>
      </div>
    </main>
  );
}

function OneTimeFrame({ loaded, token }: { loaded: OneTimeViewState; token: string }) {
  const { title, subtitle, body } = oneTimeContent(loaded, token);
  return (
    <CardUpdateFrame title={title} subtitle={subtitle}>
      {body}
    </CardUpdateFrame>
  );
}

export default function CardUpdate({ loaderData, actionData, params }: Route.ComponentProps) {
  const busy = useNavigation().state !== "idle";
  const state = loaderData.state;
  const payInvoice = loaderData.state === "ready" && loaderData.payInvoice === true;
  const amountLine =
    loaderData.state === "ready" &&
    loaderData.amountCents !== undefined &&
    loaderData.currency !== undefined
      ? payInvoice
        ? `Your payment of ${formatMoney(loaderData.amountCents, loaderData.currency)} did not go through, so the invoice is still open.`
        : `A recent payment of ${formatMoney(loaderData.amountCents, loaderData.currency)} did not go through.`
      : undefined;
  const resubscribeLine =
    loaderData.state === "resubscribe" && loaderData.planName
      ? `Your ${loaderData.planName} plan.`
      : undefined;

  return (
    <>
      {/* No Foxhound session concept applies to this public, no-login page
          (the visitor is a merchant's customer, not a Foxhound account
          holder). The header takes the root loader's theme, the one <html>
          was drawn in, so its theme button never flips the page. */}
      <Header isAuthenticated={false} />
      {state === "invalid" ? (
        <CardUpdateFrame title="Link not found">
          <Banner tone="crit">This link is invalid or has expired.</Banner>
        </CardUpdateFrame>
      ) : state === "resolved" ? (
        <CardUpdateFrame title="Nothing to do here">
          <Banner tone="ok">This payment has already been resolved. No action is needed.</Banner>
        </CardUpdateFrame>
      ) : state === "done" ? (
        <CardUpdateFrame title="Payment method updated">
          <Banner tone="ok">Your payment method has been updated. Thank you.</Banner>
        </CardUpdateFrame>
      ) : state === "handled" ? (
        <CardUpdateFrame title="Nothing to do here">
          <Banner tone="ok">
            This subscription has already been reactivated. No action is needed.
          </Banner>
        </CardUpdateFrame>
      ) : state === "resubscribed" ? (
        <CardUpdateFrame title="Welcome back">
          <Banner tone="ok">Your subscription has been restarted. Thank you.</Banner>
        </CardUpdateFrame>
      ) : state === "finish" ||
        state === "pay" ||
        state === "paid" ||
        state === "processing" ||
        state === "canceled" ||
        state === "unavailable" ? (
        <OneTimeFrame loaded={loaderData as OneTimeViewState} token={params.token} />
      ) : state === "resubscribe" ? (
        <CardUpdateFrame title="Reactivate your subscription" subtitle={resubscribeLine}>
          {actionData?.error ? <Alert tone="crit">{actionData.error}</Alert> : null}
          <Form method="post">
            <Button type="submit" variant="primary" pending={busy}>
              {busy ? "Redirecting..." : "Reactivate my account"}
            </Button>
          </Form>
        </CardUpdateFrame>
      ) : (
        <CardUpdateFrame
          title={payInvoice ? "Pay your invoice" : "Update your payment method"}
          subtitle={amountLine}
        >
          {state === "setup_failed" ? (
            <Alert tone="crit">
              We could not confirm your payment method update. Please try again.
            </Alert>
          ) : null}
          {actionData?.error ? <Alert tone="crit">{actionData.error}</Alert> : null}
          {payInvoice ? (
            <>
              {loaderData.state === "ready" && loaderData.openFailed ? (
                <Alert tone="crit">Could not open the invoice. Please try again.</Alert>
              ) : null}
              <ButtonLink href={`/p/${params.token}?go=1`} variant="primary">
                Pay invoice
              </ButtonLink>
            </>
          ) : (
            <Form method="post">
              <Button type="submit" variant="primary" pending={busy}>
                {busy ? "Redirecting..." : "Update payment method"}
              </Button>
            </Form>
          )}
        </CardUpdateFrame>
      )}
    </>
  );
}
