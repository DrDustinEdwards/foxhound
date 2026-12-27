import { PRIVATE_PAGE_HEADERS } from "@dustinedwards/site-runtime/edge-cache";
import { Alert, Banner } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { ButtonLink } from "capsomer/react/link";
import { data, Form, redirect, useNavigation } from "react-router";

import "capsomer/banner.css";
import "capsomer/button.css";

import { CardUpdateFrame } from "~/components/card-update-frame";
import {
  failedLine,
  ONE_TIME_TITLES,
  oneTimeContent,
  type OneTimeViewState,
} from "~/components/one-time-payment";
import { getDb } from "~/db";
import { hasCardUpdateSignal, insertCardUpdateSignal } from "~/lib/card-update/signal";
import { createCardUpdateSession, finalizeCardUpdateSession } from "~/lib/card-update/service";
import { oneTimeLoader, payOneTimePayment } from "~/lib/card-update/one-time.server";
import { verifyCardUpdateToken } from "~/lib/card-update/token";
import {
  answer,
  type PageData,
  resubscribeAction,
  resubscribeLoader,
} from "~/lib/card-update/resubscribe.server";
import { readForm } from "@dustinedwards/site-runtime/body";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { chargeNewCard } from "~/lib/cron/new-card";
import { ENDED_SUBSCRIPTION } from "~/lib/engine/retry-step";
import {
  KIND_HAND_PAID_INVOICE,
  KIND_PAYMENT,
  isOneTimePayment,
} from "~/lib/recovery/payment-kind";
import { hostedInvoiceUrl, resolveTarget } from "~/lib/card-update/target.server";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import { isWithinRateLimit } from "~/lib/http/rate-limit";
import {
  RATE_LIMIT_PAY_ATTEMPT,
  RATE_LIMIT_PAY_ATTEMPT_DAILY,
} from "~/lib/http/rate-limit-buckets";
import { canReachConnection, reachConnection } from "~/lib/stripe/connection-client";

import type { Route } from "./+types/card-update";
import "~/auth.css";

export const handle = { hydrate: true, privatePage: true };

// Token-bearing, so never cacheable by a shared intermediary.
export const headers = () => PRIVATE_PAGE_HEADERS;

export function meta({ loaderData }: Route.MetaArgs) {
  const title = tabTitle(loaderData);
  return [
    {
      title: loaderData?.merchantName ? `${title} - ${loaderData.merchantName}` : title,
    },
  ];
}

// The no-login page every customer link opens. The token is verified before anything else runs. Every Stripe call is on the merchant's connected account, never the platform key. A card update's successful return records the card_update attribution signal.

/** The headings, which the tab's title repeats. */
const TITLES = {
  invalid: "Link Not Found",
  resolved: "Nothing to Do Here",
  handled: "Nothing to Do Here",
  ended: "This Offer Has Ended",
  done: "Payment Method Updated",
  resubscribe: "Reactivate Your Subscription",
  resubscribed: "Welcome Back",
  ...ONE_TIME_TITLES,
} as const;

const NOTICES = {
  invalid:
    "This link is invalid or has expired. Contact the business you were paying for a new one.",
  resolved: "This payment has already been resolved. No action is needed.",
  done: "Your payment method has been updated. Thank you.",
  handled: "This subscription has already been reactivated. No action is needed.",
  ended: "This plan can no longer be restarted from this link. You have not been charged.",
  resubscribed: "Your subscription has been restarted. Thank you.",
} as const;

function tabTitle(loaded: PageData | undefined): string {
  if (!loaded || loaded.state === "ready" || loaded.state === "setup_failed") {
    return loaded?.state === "ready" && loaded.payInvoice
      ? "Pay your invoice"
      : "Update your payment method";
  }
  return TITLES[loaded.state];
}

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const token = params.token;
  const payload = await verifyCardUpdateToken(env, token);
  if (!payload) {
    return data<PageData>({ state: "invalid" });
  }

  if (payload.winBackSequenceId) {
    return resubscribeLoader(env, request, payload.winBackSequenceId, payload.accountId);
  }

  const target = await resolveTarget(env, payload);
  // Bound to a const: narrowing a property does not survive being copied later.
  const connection = target?.connection;
  if (!target || !canReachConnection(connection)) {
    return data<PageData>({ state: "invalid" });
  }
  // Stripe returns from a 3D Secure or bank page with the PaymentIntent's client secret in the query. Drop it first, so it never stays in history or a Referer.
  const url = new URL(request.url);
  if (url.searchParams.has("payment_intent_client_secret")) {
    throw redirect(`/p/${token}?returned=1`);
  }
  const oneTime = isOneTimePayment(target.kind ?? "");
  if (target.resolved) {
    // A customer who just paid here is told it went through; a row that ended another way has nothing to thank them for.
    const paidHere = oneTime && target.recovered && url.searchParams.get("returned") === "1";
    return answer(target, { state: paidHere ? "paid" : "resolved" });
  }

  if (oneTime) {
    return answer(target, await oneTimeLoader(env, request, { ...target, connection }));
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
        return answer(target, { state: "setup_failed" });
      }
      // Recovery mode only: an alert has no failed payment to attribute to or retry.
      if (target.failedPaymentId) {
        const db = getDb(env);
        if (!(await hasCardUpdateSignal(db, target.failedPaymentId))) {
          await insertCardUpdateSignal(db, {
            failedPaymentId: target.failedPaymentId,
            accountId: payload.accountId,
            occurredAt: new Date(),
          });
        }
        // Never throws; a failed charge leaves the schedule as it was.
        await chargeNewCard(
          env,
          payload.accountId,
          {
            customerId: target.stripeCustomerId,
            paymentMethodId: result.paymentMethodId,
            subscriptionId: null,
          },
          target.failedPaymentId,
        );
      }
    } catch {
      // Never log the error object: it can carry request/token context.
      return answer(target, { state: "setup_failed" });
    }
    // Clean URL, so a refresh never re-finalizes the session_id.
    throw redirect(`/p/${token}?done=1`);
  }

  if (url.searchParams.get("done") === "1") return answer(target, { state: "done" });
  const ready = {
    state: "ready",
    amountCents: target.amountCents,
    currency: target.currency,
  } as const;
  if (target.kind !== KIND_HAND_PAID_INVOICE) return answer(target, ready);
  // A hand-paid invoice's button is a link with ?go=1, redirected to Stripe's page for it (why not a form: card-update/one-time.server.ts).
  if (url.searchParams.get("go") !== "1") return answer(target, { ...ready, payInvoice: true });
  const hosted = target.invoiceId
    ? await hostedInvoiceUrl(env, connection, target.invoiceId)
    : null;
  if (hosted) throw redirect(hosted);
  return answer(target, { ...ready, payInvoice: true, openFailed: true });
}

export async function action({ request, params, context }: Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  const token = params.token;
  const payload = await verifyCardUpdateToken(env, token);
  if (!payload) {
    return data({ error: "This link is invalid or has expired." }, { status: 400 });
  }

  if (payload.winBackSequenceId) {
    return resubscribeAction(env, request, {
      token,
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

  const pageUrl = `${new URL(request.url).origin}/p/${token}`;
  // Capped per failed payment, not per address, so a stolen link cannot test cards from many addresses.
  if (target.kind === KIND_PAYMENT) {
    const attemptKey = target.failedPaymentId ?? target.linkRef;
    const within = (bucket: string, rule: { max: number; windowMs: number }) =>
      isWithinRateLimit(env, bucket, attemptKey, rule.max, rule.windowMs, {
        failClosed: true,
      });
    if (
      !(await within("pay-attempt", RATE_LIMIT_PAY_ATTEMPT)) ||
      !(await within("pay-attempt-day", RATE_LIMIT_PAY_ATTEMPT_DAILY))
    ) {
      return data(
        { error: "Too many tries on this payment. Please try again later." },
        { status: 429 },
      );
    }
    const form = await readForm(request, BODY_MAX_BYTES);
    const confirmationToken = form.get("confirmation_token");
    const outcome = await payOneTimePayment(
      env,
      { ...target, connection },
      typeof confirmationToken === "string" ? confirmationToken : "",
      pageUrl,
    );
    if (outcome.kind === "redirect") return redirect(outcome.url);
    return data({ error: outcome.message }, { status: outcome.status });
  }

  // Both are links answered by the loader (?go=1), never this form.
  if (isOneTimePayment(target.kind ?? "") || target.kind === KIND_HAND_PAID_INVOICE) {
    return data({ error: "Use the button on this page." }, { status: 400 });
  }

  try {
    const stripe = await reachConnection(env, connection);
    // A subscription that ended takes no new card and its invoice is never charged.
    if (target.failedPaymentId && target.subscriptionId) {
      const { status } = await stripe.subscriptions.retrieve(target.subscriptionId);
      if (ENDED_SUBSCRIPTION.includes(status)) {
        return data(
          {
            error:
              "This subscription has ended, so there is nothing to update. You have not been charged.",
          },
          { status: 400 },
        );
      }
    }
    const session = await createCardUpdateSession({
      stripe,
      customerId: target.stripeCustomerId,
      linkRef: target.linkRef,
      currency: target.currency,
      successUrl: `${pageUrl}?session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: pageUrl,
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

function OneTimeFrame({ loaded, token }: { loaded: OneTimeViewState & PageData; token: string }) {
  const { subtitle, body } = oneTimeContent(loaded, token);
  return (
    <CardUpdateFrame
      merchantName={loaded.merchantName}
      title={ONE_TIME_TITLES[loaded.state]}
      subtitle={subtitle}
    >
      {body}
    </CardUpdateFrame>
  );
}

export default function CardUpdate({ loaderData, actionData, params }: Route.ComponentProps) {
  const busy = useNavigation().state !== "idle";
  const state = loaderData.state;
  const payInvoice = loaderData.state === "ready" && loaderData.payInvoice === true;
  const merchantName = loaderData.merchantName;
  const amountLine =
    loaderData.state === "ready" &&
    loaderData.amountCents !== undefined &&
    loaderData.currency !== undefined
      ? `${failedLine({
          amountCents: loaderData.amountCents,
          currency: loaderData.currency,
          merchantName,
          purchase: loaderData.purchase,
        })}${payInvoice ? " The invoice is still open." : ""}`
      : merchantName
        ? `For your payments to ${merchantName}.`
        : undefined;
  const notice = Object.hasOwn(NOTICES, state) ? (state as keyof typeof NOTICES) : null;
  const resubscribeLine =
    loaderData.state === "resubscribe" && loaderData.planName
      ? `Your ${loaderData.planName} plan.`
      : undefined;

  return (
    <>
      {notice ? (
        <CardUpdateFrame merchantName={merchantName} title={TITLES[notice]}>
          <Banner tone={notice === "invalid" ? "crit" : "ok"}>{NOTICES[notice]}</Banner>
        </CardUpdateFrame>
      ) : Object.hasOwn(ONE_TIME_TITLES, state) ? (
        <OneTimeFrame loaded={loaderData as OneTimeViewState & PageData} token={params.token} />
      ) : state === "resubscribe" ? (
        <CardUpdateFrame
          merchantName={merchantName}
          title={TITLES.resubscribe}
          subtitle={resubscribeLine}
        >
          {actionData?.error ? <Alert tone="crit">{actionData.error}</Alert> : null}
          <Form method="post">
            <Button type="submit" variant="primary" pending={busy}>
              {busy ? "Redirecting..." : "Reactivate my account"}
            </Button>
          </Form>
        </CardUpdateFrame>
      ) : (
        <CardUpdateFrame
          merchantName={merchantName}
          title={tabTitle(loaderData)}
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
