import { PRIVATE_PAGE_HEADERS } from "@dustinedwards/site-runtime/edge-cache";
import { Alert, Banner } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { and, eq } from "drizzle-orm";
import type { ReactNode } from "react";
import { data, Form, redirect, useNavigation } from "react-router";

import "capsomer/banner.css";
import "capsomer/button.css";
import "capsomer/panel.css";
import "~/site-header.css";

import { Header } from "~/components/header";
import { Wordmark } from "~/components/wordmark";
import { expiringCardAlerts, failedPayments, getDb, winBackSequences } from "~/db";
import { buildCardUpdateSignal, hasCardUpdateSignal } from "~/lib/card-update/signal";
import {
  createCardUpdateSession,
  createResubscribeSession,
  finalizeCardUpdateSession,
} from "~/lib/card-update/service";
import { verifyCardUpdateToken } from "~/lib/card-update/token";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { retryOnUpdatedCard } from "~/lib/cron/recovery-tick";
import { DEMO_ACCOUNT_ID_PREFIX } from "~/lib/constants";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import { isWinbackResubscribable } from "~/lib/recovery/winback";
import { listActiveConnections } from "~/lib/stripe/connections.server";
import {
  type ConnectionCredential,
  canReachConnection,
  reachConnection,
} from "~/lib/stripe/connection-client";

import type { Route } from "./+types/card-update";
import "~/auth.css";

export const handle = { hydrate: true, privatePage: true };

// Per-recipient, token-bearing, and it resolves to a specific failed payment and a Stripe Checkout session, so it is never cacheable by a shared intermediary (see the same note on unsubscribe.tsx).
export const headers = () => PRIVATE_PAGE_HEADERS;

export function meta() {
  return [{ title: "Update payment method - Foxhound" }];
}

// Hosted no-login card-update page. The token is HMAC-signed and stateless (app/lib/card-update/token.ts, as the /e/* engagement token); verified before anything else runs, so a tampered or expired link renders a clean state, never a stack trace. Payment-method collection is a Stripe-hosted Checkout Session in `setup` mode on the CONNECTED account (the merchant's own Stripe, via their decrypted OAuth token, never the platform key, never logged). On a successful return, records the card_update attribution signal that webhooks/process.ts's resolveRecoveryAttribution reads.

type LoaderState =
  | { state: "invalid" }
  | { state: "resolved" }
  | { state: "setup_failed" }
  // `amountCents`/`currency` are ABSENT in alert mode: nothing has failed, so there is no amount to name and the subtitle is omitted. Every other string on the page is unchanged between the two modes.
  // `payInvoice` is the hand-paid invoice's mode: the one button opens Stripe's own page for paying that invoice, and no card is collected here.
  | { state: "ready"; amountCents?: number; currency?: string; payInvoice?: boolean }
  | { state: "done" }
  // RESUBSCRIBE MODE: a separate set of states, because nothing has failed and no card is being collected: the customer canceled, and the one button restarts the subscription on Stripe.
  | { state: "resubscribe"; planName: string | null }
  | { state: "handled" }
  | { state: "resubscribed" };

export interface ConnectionCandidate extends ConnectionCredential {
  id: string;
}

/** Resolve which stripe_connections row a failed payment's card-update flow should use. An account can have more than one active connection (connect-callback.ts inserts a new row with isPrimary:true whenever a DIFFERENT stripeUserId connects), and picking an arbitrary one risked calling Stripe with a customerId that belongs to a DIFFERENT connected account. Prefers the connection the failed payment was recorded against (failed_payments.stripe_connection_id, set at intake, webhooks/batches.ts buildIntakeBatch); falls back to the single active connection only for older rows recorded before that column was populated, and never guesses among multiple. */
export function resolveConnectionForFailedPayment(
  candidates: ConnectionCandidate[],
  stripeConnectionId: string | null,
): ConnectionCandidate | null {
  if (stripeConnectionId) {
    return candidates.find((c) => c.id === stripeConnectionId) ?? null;
  }
  return candidates.length === 1 ? candidates[0] : null;
}

interface CardUpdateTarget {
  /** The link's own row: the failed payment, or the alert. A Checkout session
   *  carries it, so the return leg accepts only a session made for this link. */
  linkRef: string;
  /** Present in recovery mode only; alert mode records no attribution signal. */
  failedPaymentId: string | null;
  stripeCustomerId: string;
  /** Recovery mode may pin the subscription; an alert has none, and
   *  finalizeCardUpdateSession already updates the CUSTOMER default either way. */
  subscriptionId: string | null;
  /** The failed invoice, so a payment recorded before its subscription was
   *  stored can still find the subscription at finalize time. */
  invoiceId?: string | null;
  connection: ConnectionCandidate | null;
  resolved: boolean;
  amountCents?: number;
  currency?: string;
  /** The invoice is one the customer pays by hand (failed_payments.hand_paid). */
  handPaid?: boolean;
}

/** ALERT MODE's target. The alert row carries the customer and the connection the scan found it on, so nothing here depends on a failed payment existing. A soft-deleted alert resolves to nothing and the page renders "invalid", rather than inviting a customer to update a card against a withdrawn warning. */
async function loadAlertTarget(
  env: Env,
  alertId: string,
  accountId: string,
): Promise<CardUpdateTarget | null> {
  const db = getDb(env);
  const [alertRows, connectionRows] = await Promise.all([
    db
      .select({
        id: expiringCardAlerts.id,
        stripeCustomerId: expiringCardAlerts.stripeCustomerId,
        stripeConnectionId: expiringCardAlerts.stripeConnectionId,
        deletedAt: expiringCardAlerts.deletedAt,
      })
      .from(expiringCardAlerts)
      .where(and(eq(expiringCardAlerts.id, alertId), eq(expiringCardAlerts.accountId, accountId)))
      .limit(1),
    listActiveConnections(db, accountId),
  ]);
  const alert = alertRows[0];
  if (!alert || alert.deletedAt) return null;
  return {
    linkRef: alert.id,
    failedPaymentId: null,
    stripeCustomerId: alert.stripeCustomerId,
    subscriptionId: null,
    connection: resolveConnectionForFailedPayment(connectionRows, alert.stripeConnectionId),
    resolved: false,
  };
}

/** What resubscribe mode resolves to. Deliberately NOT a CardUpdateTarget: there is no failed payment, no amount and no card to collect. */
export interface ResubscribeTarget {
  sequenceId: string;
  stripeCustomerId: string;
  stripeSubscriptionId: string;
  planName: string | null;
  status: string;
  connection: ConnectionCandidate | null;
}

/** RESUBSCRIBE MODE's target, read off `win_back_sequences`. The sequence carries the canceled subscription id, which is what the price is re-read from at click time: neither side stores a price id. */
async function loadResubscribeTarget(
  env: Env,
  sequenceId: string,
  accountId: string,
): Promise<ResubscribeTarget | null> {
  const db = getDb(env);
  const [sequenceRows, connectionRows] = await Promise.all([
    db
      .select({
        id: winBackSequences.id,
        stripeCustomerId: winBackSequences.stripeCustomerId,
        stripeSubscriptionId: winBackSequences.stripeSubscriptionId,
        planName: winBackSequences.planName,
        status: winBackSequences.status,
        stripeConnectionId: winBackSequences.stripeConnectionId,
      })
      .from(winBackSequences)
      .where(and(eq(winBackSequences.id, sequenceId), eq(winBackSequences.accountId, accountId)))
      .limit(1),
    listActiveConnections(db, accountId),
  ]);
  const sequence = sequenceRows[0];
  if (!sequence) return null;
  return {
    sequenceId: sequence.id,
    stripeCustomerId: sequence.stripeCustomerId,
    stripeSubscriptionId: sequence.stripeSubscriptionId,
    planName: sequence.planName,
    status: sequence.status,
    connection: resolveConnectionForFailedPayment(connectionRows, sequence.stripeConnectionId),
  };
}

async function loadTarget(env: Env, failedPaymentId: string, accountId: string) {
  const db = getDb(env);
  const [failedPaymentRows, connectionRows] = await Promise.all([
    db
      .select({
        id: failedPayments.id,
        status: failedPayments.status,
        stripeCustomerId: failedPayments.stripeCustomerId,
        subscriptionId: failedPayments.subscriptionId,
        stripeInvoiceId: failedPayments.stripeInvoiceId,
        amountCents: failedPayments.amountCents,
        currency: failedPayments.currency,
        handPaid: failedPayments.handPaid,
        stripeConnectionId: failedPayments.stripeConnectionId,
      })
      .from(failedPayments)
      .where(and(eq(failedPayments.id, failedPaymentId), eq(failedPayments.accountId, accountId)))
      .limit(1),
    listActiveConnections(db, accountId),
  ]);
  const failedPayment = failedPaymentRows[0] ?? null;
  const connection = failedPayment
    ? resolveConnectionForFailedPayment(connectionRows, failedPayment.stripeConnectionId)
    : null;
  return { failedPayment, connection };
}

/** Dispatch on which id the token carries. A token with NEITHER resolves to null and the page renders "invalid", so the optional `failedPaymentId` can never become a way to reach a live Checkout session with no target. */
async function resolveTarget(
  env: Env,
  payload: { failedPaymentId?: string; expiringCardAlertId?: string; accountId: string },
): Promise<CardUpdateTarget | null> {
  if (payload.failedPaymentId) {
    const { failedPayment, connection } = await loadTarget(
      env,
      payload.failedPaymentId,
      payload.accountId,
    );
    if (!failedPayment) return null;
    return {
      linkRef: failedPayment.id,
      failedPaymentId: failedPayment.id,
      stripeCustomerId: failedPayment.stripeCustomerId,
      subscriptionId: failedPayment.subscriptionId,
      invoiceId: failedPayment.stripeInvoiceId,
      connection,
      resolved: failedPayment.status !== "active",
      amountCents: failedPayment.amountCents,
      currency: failedPayment.currency,
      handPaid: failedPayment.handPaid,
    };
  }
  if (payload.expiringCardAlertId) {
    return loadAlertTarget(env, payload.expiringCardAlertId, payload.accountId);
  }
  return null;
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
  if (target.resolved) {
    return data<LoaderState>({ state: "resolved" });
  }

  const url = new URL(request.url);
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
  return data<LoaderState>({
    state: "ready",
    amountCents: target.amountCents,
    currency: target.currency,
    payInvoice: target.handPaid === true,
  });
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

  // AN INVOICE THE CUSTOMER PAYS BY HAND goes to Stripe's own page for that invoice, where they pay it with any method
  // the merchant accepts. No card is collected or stored here and Foxhound charges nothing: the payment is the
  // customer's own act on Stripe, and invoice.payment_succeeded records the recovery.
  if (target.handPaid && target.invoiceId) {
    try {
      const stripe = await reachConnection(env, connection);
      const invoice = await stripe.invoices.retrieve(target.invoiceId);
      if (invoice.status === "open" && invoice.hosted_invoice_url) {
        return redirect(invoice.hosted_invoice_url);
      }
    } catch {
      // Never log the error object: it can carry request/token context.
    }
    return data({ error: "Could not open the invoice. Please try again." }, { status: 502 });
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

export default function CardUpdate({ loaderData, actionData }: Route.ComponentProps) {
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
          <Form method="post">
            <Button type="submit" variant="primary" pending={busy}>
              {busy ? "Redirecting..." : payInvoice ? "Pay invoice" : "Update payment method"}
            </Button>
          </Form>
        </CardUpdateFrame>
      )}
    </>
  );
}
