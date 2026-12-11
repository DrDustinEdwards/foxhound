// Foxhound's backend, as the app sees it: the Worker's /api/stripe-app/* routes (app/lib/stripe-app/api.server.ts).
// Each call carries a Stripe signature for this Dashboard user and account, made for that one call: it also signs
// the route and the object or dispute the call is about, so a signature cannot be sent with another call. The
// backend rebuilds the signed payload from the path and the body's livemode, user_id, account_id and object_id or
// dispute_id; anything else in the body is unsigned detail.

import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import fetchStripeSignature from "@stripe/ui-extension-sdk/signature";

import type {
  PanelDispute,
  PanelDisputeReview,
  PanelPayment,
  PanelRecovery,
} from "../../../app/lib/stripe-app/panel-types";

export const FOXHOUND_ORIGIN = "https://foxhoundapp.com";

export type FoxhoundStatus =
  | { linked: true; livemode: boolean; accountName: string | null; accountId: string }
  | { linked: false; livemode: boolean; linkUrl: string; pendingEmail: string | null };

/** A Foxhound page of the linked account. It goes by way of /open, which offers the switch when the person is on
 *  another of their Foxhound accounts, so a settings link from a test install never opens the live account's. */
export function accountPage(accountId: string, path: string): string {
  return `${FOXHOUND_ORIGIN}/open?${new URLSearchParams({ account: accountId, to: path })}`;
}

/** Money as the backend sends it: one entry per currency, in the currency's minor unit. */
export type Amount = { currency: string; cents: number };

/** The linked account's headline figures: the same numbers Foxhound's console shows. */
type FoxhoundSummary = {
  livemode: boolean;
  recoveredThisMonth: Amount[];
  recoveryRatePct: number | null;
  atRisk: Amount[];
  activeSequenceCount: number;
  openDisputeCount: number;
  disputesDueSoonCount: number;
  /** How near a deadline counts as due soon. */
  disputesDueSoonHours: number;
};

/** A refusal from the backend, by its error code (not_configured, no_pending_link, wrong_code, link_refused, ...). */
export class FoxhoundError extends Error {
  constructor(
    readonly code: string,
    readonly reason?: string,
  ) {
    super(code);
  }
}

/** What a failed call threw, as a refusal: the backend's own, or unreachable when no answer came. */
export const asError = (err: unknown) =>
  err instanceof FoxhoundError ? err : new FoxhoundError("unreachable");

/** Who is asking and where: the Dashboard may hand a new context object on each render for the same caller. */
export const callerKey = (context: ExtensionContextValue) =>
  `${context.environment.mode}:${context.userContext.id}:${context.userContext.account.id}`;

async function call<T>(
  path: string,
  context: ExtensionContextValue,
  extra: Record<string, string> = {},
): Promise<T> {
  const livemode = context.environment.mode === "live";
  const signature = await fetchStripeSignature({
    livemode,
    route: path,
    object: extra.object_id ?? extra.dispute_id ?? "",
  });
  const res = await fetch(`${FOXHOUND_ORIGIN}/api/stripe-app/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Stripe-Signature": signature },
    body: JSON.stringify({
      livemode,
      user_id: context.userContext.id,
      account_id: context.userContext.account.id,
      ...extra,
    }),
  });
  const body = ((await res.json().catch(() => null)) ?? {}) as { error?: string; reason?: string };
  if (!res.ok) throw new FoxhoundError(body.error ?? `http_${res.status}`, body.reason);
  return body as T;
}

/** Whether this Stripe account, in the Dashboard's mode, is linked to Foxhound. */
export const fetchStatus = (context: ExtensionContextValue) =>
  call<FoxhoundStatus>("status", context);

/** Where Confirm sends the person who asked, to approve the link on foxhoundapp.com: Stripe's PKCE flow for apps
 *  (docs.stripe.com/stripe-apps/pkce-oauth-flow), with the state and challenge from createOAuthState. Foxhound sends
 *  the answer back to the Dashboard, which hands it to the app as oauthContext. */
export function authorizeUrl(
  context: ExtensionContextValue,
  pkce: { state: string; challenge: string },
): string {
  const live = context.environment.mode === "live";
  const query = new URLSearchParams({
    stripe_account: context.userContext.account.id,
    mode: live ? "live" : "test",
    state: pkce.state,
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
    redirect_uri: `https://dashboard.stripe.com/${live ? "" : "test/"}apps-oauth/foxhound`,
  });
  return `${FOXHOUND_ORIGIN}/stripe-app/authorize?${query}`;
}

/** Attach the waiting link request, with the code foxhoundapp.com sent back once the person who asked approved and
 *  the PKCE verifier the Dashboard kept for it. Only this signed call can, so a forwarded link alone never does. */
export const confirmLink = (
  context: ExtensionContextValue,
  proof: { code: string; verifier: string },
) =>
  call<FoxhoundStatus>("confirm", context, {
    account_name: context.userContext.account.name ?? "",
    code: proof.code,
    verifier: proof.verifier,
  });

/** The linked account's headline figures; refused with not_linked when the account is not linked. */
export const fetchSummary = (context: ExtensionContextValue) =>
  call<FoxhoundSummary>("summary", context);

/** The id of the Stripe object a detail panel is open on. */
const objectId = (context: ExtensionContextValue) => context.environment.objectContext?.id ?? "";

/** The invoice's recovery, or null when Foxhound never saw it fail. */
export const fetchInvoice = (context: ExtensionContextValue) =>
  call<{ recovery: PanelRecovery | null }>("invoice", context, { object_id: objectId(context) });

/** The customer's recoveries and disputes, newest first. */
export const fetchCustomer = (context: ExtensionContextValue) =>
  call<{ recoveries: PanelRecovery[]; disputes: PanelDispute[] }>("customer", context, {
    object_id: objectId(context),
  });

/** What Foxhound has on this payment: its failed payment, found by the payment intent the page is open on, and its
 *  disputes, by that payment intent or the charge. */
export const fetchPayment = (context: ExtensionContextValue) =>
  call<PanelPayment>("payment", context, { object_id: objectId(context) });

/** One dispute's saved evidence, and whether this Stripe user may approve it. */
export const fetchDispute = (context: ExtensionContextValue, disputeId: string) =>
  call<PanelDisputeReview>("dispute", context, { dispute_id: disputeId });

/** Approve the dispute's saved evidence and have Foxhound submit it to Stripe; answers the dispute as it now stands. */
export const approveDispute = (context: ExtensionContextValue, disputeId: string) =>
  call<PanelDisputeReview>("approve", context, { dispute_id: disputeId });
