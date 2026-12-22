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
import {
  createCardUpdateSession,
  createResubscribeSession,
  finalizeCardUpdateSession,
} from "~/lib/card-update/service";
import { oneTimeLoader, payOneTimePayment } from "~/lib/card-update/one-time.server";
import { verifyCardUpdateToken } from "~/lib/card-update/token";
import { readForm } from "@dustinedwards/site-runtime/body";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { chargeNewCard } from "~/lib/cron/new-card";
import { DEMO_ACCOUNT_ID_PREFIX } from "~/lib/constants";
import {
  KIND_HAND_PAID_INVOICE,
  KIND_PAYMENT,
  isOneTimePayment,
} from "~/lib/recovery/payment-kind";
import { isWinbackResubscribable, WINBACK_STATUS } from "~/lib/recovery/winback";
import {
  hostedInvoiceUrl,
  loadResubscribeTarget,
  resolveTarget,
} from "~/lib/card-update/target.server";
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

// Per-recipient and token-bearing, so never cacheable by a shared intermediary.
export const headers = () => PRIVATE_PAGE_HEADERS;

export function meta({ loaderData }: Route.MetaArgs) {
  const title = tabTitle(loaderData);
  return [
    {
      title: loaderData?.merchantName ? `${title} - ${loaderData.merchantName}` : title,
    },
  ];
}

// The no-login page every customer link opens. The token (card-update/token.ts) is verified before anything else
// runs, so a tampered or expired link renders "invalid", never a stack trace. Every Stripe call is on the merchant's
// connected account, never the platform key. A card update is a Stripe-hosted Checkout Session in `setup` mode, and
// its successful return records the card_update attribution signal (card-update/signal.ts).

type LoaderState =
  | { state: "invalid" }
  | { state: "resolved" }
  | { state: "setup_failed" }
  // `amountCents`/`currency` are absent in alert mode, where nothing has failed. `payInvoice` is a hand-paid invoice:
  // the button opens Stripe's page for it; `openFailed`: that page could not be opened.
  | {
      state: "ready";
      amountCents?: number;
      currency?: string;
      payInvoice?: boolean;
      openFailed?: boolean;
    }
  | { state: "done" }
  // Resubscribe mode: the customer canceled, and the one button restarts the subscription on Stripe.
  | { state: "resubscribe"; planName: string | null }
  | { state: "handled" }
  | { state: "ended" }
  | { state: "resubscribed" }
  // A failed one-time payment (app/lib/card-update/one-time.server.ts).
  | OneTimeViewState;

/** One answer: the state, and whose page this is. The page is the merchant's to the customer, so their name leads it.
 *  `purchase` is what the failed payment was for. Both are absent only where the link leads to nothing. */
type PageData = LoaderState & {
  merchantName?: string | null;
  purchase?: string | null;
};

function answer(
  target: { merchantName: string | null; purchase?: string | null },
  state: LoaderState,
) {
  return data<PageData>({
    merchantName: target.merchantName,
    ...(target.purchase ? { purchase: target.purchase } : {}),
    ...state,
  });
}

/** The page's headings, which the tab's title repeats; the card form's is drawn where it is asked for. */
const TITLES = {
  invalid: "Link not found",
  resolved: "Nothing to do here",
  handled: "Nothing to do here",
  ended: "This offer has ended",
  done: "Payment method updated",
  resubscribe: "Reactivate your subscription",
  resubscribed: "Welcome back",
  ...ONE_TIME_TITLES,
} as const;

/** The states that are one sentence under the heading: a crit banner for a bad link, an ok one for the rest. */
const NOTICES = {
  invalid:
    "This link is invalid or has expired. Contact the business you were paying for a new one.",
  resolved: "This payment has already been resolved. No action is needed.",
  done: "Your payment method has been updated. Thank you.",
  handled: "This subscription has already been reactivated. No action is needed.",
  ended: "This plan can no longer be restarted from this link. You have not been charged.",
  resubscribed: "Your subscription has been restarted. Thank you.",
} as const;

/** The tab's title: the page's heading. */
function tabTitle(loaded: PageData | undefined): string {
  if (!loaded || loaded.state === "ready" || loaded.state === "setup_failed") {
    return loaded?.state === "ready" && loaded.payInvoice
      ? "Pay your invoice"
      : "Update your payment method";
  }
  return TITLES[loaded.state];
}

/** Resubscribe mode's loader. No Stripe call: the Checkout Session is created on the click, not on the render. */
async function resubscribeLoader(
  env: Env,
  request: Request,
  sequenceId: string,
  accountId: string,
) {
  const target = await loadResubscribeTarget(env, sequenceId, accountId);
  if (!target || !canReachConnection(target.connection)) {
    return data<PageData>({ state: "invalid" });
  }
  if (target.status === WINBACK_STATUS.REACTIVATED) return answer(target, { state: "handled" });
  // Back from a completed session. Nothing is written here: the webhook records the reactivation from the session's
  // metadata, which a browser redirect cannot fake.
  if (new URL(request.url).searchParams.get("done") === "1") {
    return answer(target, { state: "resubscribed" });
  }
  if (!target.enabled || !isWinbackResubscribable(target.status)) {
    return answer(target, { state: "ended" });
  }
  return answer(target, { state: "resubscribe", planName: target.planName });
}

/** Resubscribe mode's POST: creates the Checkout Session on the connected account and redirects to Stripe. A click
 *  is not a reactivation, so nothing is recorded; the session's metadata ties it back to the sequence. */
async function resubscribeAction(
  env: Env,
  request: Request,
  input: {
    token: string;
    sequenceId: string;
    accountId: string;
    stepNumber: number;
  },
) {
  // A demo account never reaches Stripe.
  if (input.accountId.startsWith(DEMO_ACCOUNT_ID_PREFIX)) {
    return data({ error: "This link is not available on a demo account." }, { status: 400 });
  }

  const target = await loadResubscribeTarget(env, input.sequenceId, input.accountId);
  const connection = target?.connection;
  if (
    !target?.enabled ||
    !canReachConnection(connection) ||
    !isWinbackResubscribable(target.status)
  ) {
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
    if (!session.ok) {
      const error =
        session.refusal === "already_back"
          ? "You already have this subscription."
          : "This plan is no longer available.";
      return data({ error }, { status: 400 });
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
  const payload = await verifyCardUpdateToken(env, token);
  if (!payload) {
    return data<PageData>({ state: "invalid" });
  }

  if (payload.winBackSequenceId) {
    return resubscribeLoader(env, request, payload.winBackSequenceId, payload.accountId);
  }

  const target = await resolveTarget(env, payload);
  // Bound here rather than read through the object later: narrowing a property does not survive being copied to another const.
  const connection = target?.connection;
  if (!target || !canReachConnection(connection)) {
    return data<PageData>({ state: "invalid" });
  }
  // Stripe returns the customer from a 3D Secure or bank page with the PaymentIntent's client secret in the query.
  // It is dropped before anything else answers, so it never stays in the address bar, history or a Referer;
  // `returned` stands in for it.
  const url = new URL(request.url);
  if (url.searchParams.has("payment_intent_client_secret")) {
    throw redirect(`/p/${token}?returned=1`);
  }
  const oneTime = isOneTimePayment(target.kind ?? "");
  if (target.resolved) {
    // A customer who has just paid here is usually back after the webhook recorded the recovery, and is told the
    // payment went through. A row that ended any other way has nothing to thank them for.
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
        // Charge the new card now. It never throws; a failed charge leaves the schedule as it was.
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
    // Redirect to the clean URL so a refresh never re-finalizes the same session_id.
    throw redirect(`/p/${token}?done=1`);
  }

  if (url.searchParams.get("done") === "1") return answer(target, { state: "done" });
  const ready = {
    state: "ready",
    amountCents: target.amountCents,
    currency: target.currency,
  } as const;
  if (target.kind !== KIND_HAND_PAID_INVOICE) return answer(target, ready);
  // AN INVOICE THE CUSTOMER PAYS BY HAND: the button is a link to this page with ?go=1, answered with a redirect to
  // Stripe's own page for that invoice, which can be on the merchant's own domain. Why a link and not a form is
  // told at the checkout button in app/lib/card-update/one-time.server.ts.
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
  // A one-time payment's Pay: the Payment Element's ConfirmationToken confirms the same PaymentIntent. Capped per
  // failed payment, not per address, so a stolen link cannot be used to test cards from many addresses.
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

  // Both are links answered by the loader (?go=1), never this form: Foxhound opens no card session for them.
  if (isOneTimePayment(target.kind ?? "") || target.kind === KIND_HAND_PAID_INVOICE) {
    return data({ error: "Use the button on this page." }, { status: 400 });
  }

  try {
    const session = await createCardUpdateSession({
      stripe: await reachConnection(env, connection),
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
