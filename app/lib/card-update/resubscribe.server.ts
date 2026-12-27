import { data, redirect } from "react-router";

import type { OneTimeViewState } from "~/components/one-time-payment";
import { createResubscribeSession } from "~/lib/card-update/service";
import { loadResubscribeTarget } from "~/lib/card-update/target.server";
import { DEMO_ACCOUNT_ID_PREFIX } from "~/lib/constants";
import { isWinbackResubscribable, WINBACK_STATUS } from "~/lib/recovery/winback";
import { canReachConnection, reachConnection } from "~/lib/stripe/connection-client";

// The /p/:token page's answers, and its resubscribe mode (a win-back link).

export type LoaderState =
  | { state: "invalid" }
  | { state: "resolved" }
  | { state: "setup_failed" }
  // Amount and currency are absent in alert mode, where nothing has failed. `payInvoice`: a hand-paid invoice.
  | {
      state: "ready";
      amountCents?: number;
      currency?: string;
      payInvoice?: boolean;
      openFailed?: boolean;
    }
  | { state: "done" }
  | { state: "resubscribe"; planName: string | null }
  | { state: "handled" }
  | { state: "ended" }
  | { state: "resubscribed" }
  // A failed one-time payment (app/lib/card-update/one-time.server.ts).
  | OneTimeViewState;

/** The merchant's name leads the page. Both extras are absent only where the link leads to nothing. */
export type PageData = LoaderState & {
  merchantName?: string | null;
  purchase?: string | null;
};

export function answer(
  target: { merchantName: string | null; purchase?: string | null },
  state: LoaderState,
) {
  return data<PageData>({
    merchantName: target.merchantName,
    ...(target.purchase ? { purchase: target.purchase } : {}),
    ...state,
  });
}

/** No Stripe call: the Checkout Session is created on the click. */
export async function resubscribeLoader(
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
  // Nothing is written here: the webhook records the reactivation from the session's metadata, which a redirect cannot
  // fake.
  if (new URL(request.url).searchParams.get("done") === "1") {
    return answer(target, { state: "resubscribed" });
  }
  if (!target.enabled || !isWinbackResubscribable(target.status)) {
    return answer(target, { state: "ended" });
  }
  return answer(target, { state: "resubscribe", planName: target.planName });
}

/** A click is not a reactivation, so nothing is recorded; the session's metadata ties it back to the sequence. */
export async function resubscribeAction(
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
