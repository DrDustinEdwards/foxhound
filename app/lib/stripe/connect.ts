import {
  STRIPE_AUDIT_SCOPE,
  STRIPE_CONNECT_AUTHORIZE_URL,
  STRIPE_CONNECT_SCOPE,
} from "~/lib/stripe/constants";

import { getStripe } from "./client";

import { errorMessage } from "@dustinedwards/site-runtime/log";

/** A redirect_uri registered with Stripe: /connect/callback for a merchant, /audit/callback for the audit. */
function redirectUri(env: Env, path: "/connect/callback" | "/audit/callback"): string {
  if (!env.BETTER_AUTH_URL) throw new Error("BETTER_AUTH_URL is not set");
  return `${env.BETTER_AUTH_URL}${path}`;
}

export function buildConnectAuthorizeUrl(
  env: Env,
  state: string,
  options: { scope?: string; redirectUri?: string } = {},
): string {
  if (!env.STRIPE_CLIENT_ID) throw new Error("STRIPE_CLIENT_ID is not set");
  const params = new URLSearchParams({
    client_id: env.STRIPE_CLIENT_ID,
    scope: options.scope ?? STRIPE_CONNECT_SCOPE,
    response_type: "code",
    state,
    redirect_uri: options.redirectUri ?? redirectUri(env, "/connect/callback"),
  });
  return `${STRIPE_CONNECT_AUTHORIZE_URL}?${params.toString()}`;
}

/** The audit flow's authorize URL, and the only caller that names STRIPE_AUDIT_SCOPE. */
export function buildAuditAuthorizeUrl(env: Env, state: string): string {
  return buildConnectAuthorizeUrl(env, state, {
    scope: STRIPE_AUDIT_SCOPE,
    redirectUri: redirectUri(env, "/audit/callback"),
  });
}

export interface StripeOAuthResult {
  stripeUserId: string;
  /** Plaintext access token. Encrypt before storage; never log. */
  accessToken: string;
  publishableKey: string | null;
  scope: string | null;
}

/**
 * Exchange an authorization code for connected-account credentials. A TEST-MODE TOKEN IS REFUSED.
 * Foxhound runs on a live key only and claims and ignores every test-mode webhook, so a connection
 * made with a test key (a misconfigured STRIPE_SECRET_KEY) would look connected and never recover a
 * payment. The message names the cause and carries no token, so the callback can log it.
 */
export async function exchangeConnectCode(env: Env, code: string): Promise<StripeOAuthResult> {
  const token = await getStripe(env).oauth.token({
    grant_type: "authorization_code",
    code,
  });
  if (!token.stripe_user_id || !token.access_token) {
    throw new Error("Stripe OAuth token response missing stripe_user_id/access_token");
  }
  if (token.livemode !== true) {
    throw new Error(
      "Stripe OAuth returned a test-mode token; check STRIPE_SECRET_KEY is a live key",
    );
  }
  return {
    stripeUserId: token.stripe_user_id,
    accessToken: token.access_token,
    publishableKey: token.stripe_publishable_key ?? null,
    scope: token.scope ?? null,
  };
}

/** True when a merchant connection's granted scope is the one onboarding asks
 *  for. Here so the write scope is named in this module and nowhere else. */
export function isMerchantConnectScope(scope: string | null): boolean {
  return scope === STRIPE_CONNECT_SCOPE;
}

/** Best-effort display name for the connected account. Null on any failure. */
export async function fetchConnectedAccountName(
  env: Env,
  stripeUserId: string,
): Promise<string | null> {
  try {
    const account = await getStripe(env).accounts.retrieve(stripeUserId);
    return account.business_profile?.name ?? account.settings?.dashboard?.display_name ?? null;
  } catch {
    // Non-fatal: the connection still works without a display name.
    return null;
  }
}

export interface DeauthorizeResult {
  ok: boolean;
  error?: string;
}

/**
 * Revoke a Standard Connect OAuth grant. Never throws: a failure reports ok:false so the caller can
 * log it and retry later. Callers commit the local disconnect FIRST and never roll it back on a
 * failure here: the merchant is disconnected either way, and only the grant needs a retry.
 */
export async function deauthorizeConnectedAccount(
  env: Env,
  stripeUserId: string,
): Promise<DeauthorizeResult> {
  if (!env.STRIPE_CLIENT_ID) {
    return { ok: false, error: "STRIPE_CLIENT_ID is not set" };
  }
  try {
    await getStripe(env).oauth.deauthorize({
      client_id: env.STRIPE_CLIENT_ID,
      stripe_user_id: stripeUserId,
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}
