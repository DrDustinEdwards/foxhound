// Foxhound's backend, as the app sees it: the Worker's /api/stripe-app/* routes (app/lib/stripe-app/api.server.ts).
// Each call carries a Stripe signature for this Dashboard user and account; the backend rebuilds the signed payload
// from the body's livemode, user_id and account_id, so the body sends exactly those three fields.

import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import fetchStripeSignature from "@stripe/ui-extension-sdk/signature";

export const FOXHOUND_ORIGIN = "https://foxhoundapp.com";

export type FoxhoundStatus =
  | { linked: true; livemode: boolean; accountName: string | null }
  | { linked: false; livemode: boolean; linkUrl: string; pendingEmail: string | null };

/** Money as the backend sends it: one entry per currency, in the currency's minor unit. */
export type Amount = { currency: string; cents: number };

/** The linked account's headline figures: the same numbers Foxhound's console shows. */
export type FoxhoundSummary = {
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

/** A refusal from the backend, by its error code (not_configured, no_pending_link, link_refused, ...). */
export class FoxhoundError extends Error {
  constructor(
    readonly code: string,
    readonly reason?: string,
  ) {
    super(code);
  }
}

async function call<T>(path: string, context: ExtensionContextValue): Promise<T> {
  const livemode = context.environment.mode === "live";
  const signature = await fetchStripeSignature({ livemode });
  const res = await fetch(`${FOXHOUND_ORIGIN}/api/stripe-app/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Stripe-Signature": signature },
    body: JSON.stringify({
      livemode,
      user_id: context.userContext.id,
      account_id: context.userContext.account.id,
    }),
  });
  const body = ((await res.json().catch(() => null)) ?? {}) as { error?: string; reason?: string };
  if (!res.ok) throw new FoxhoundError(body.error ?? `http_${res.status}`, body.reason);
  return body as T;
}

/** Whether this Stripe account, in the Dashboard's mode, is linked to Foxhound. */
export const fetchStatus = (context: ExtensionContextValue) =>
  call<FoxhoundStatus>("status", context);

/** Attach the waiting link request. Only this signed call can, so a forwarded link alone never does. */
export const confirmLink = (context: ExtensionContextValue) =>
  call<FoxhoundStatus>("confirm", context);

/** The linked account's headline figures; refused with not_linked when the account is not linked. */
export const fetchSummary = (context: ExtensionContextValue) =>
  call<FoxhoundSummary>("summary", context);
