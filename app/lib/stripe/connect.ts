import { STRIPE_AUDIT_SCOPE, STRIPE_CONNECT_AUTHORIZE_URL } from "~/lib/stripe/constants";

import { getStripe } from "./client";

import { errorMessage } from "@dustinedwards/site-runtime/log";

// Stripe Connect OAuth, kept for two things only: the anonymous audit's short-lived grant, and revoking the grants
// of merchants who connected before the Stripe App (their connections keep working). A merchant connects through the
// Stripe App install (app/lib/stripe-app/install.ts), never through Connect onboarding: Stripe's app review lists
// "test links that go through Connect onboarding instead of app installation" as a reason to reject
// (https://docs.stripe.com/stripe-apps/publish-app).

/** The audit flow's Connect authorize URL, returning to /audit/callback. */
export function buildAuditAuthorizeUrl(env: Env, state: string): string {
  if (!env.STRIPE_CLIENT_ID) throw new Error("STRIPE_CLIENT_ID is not set");
  if (!env.BETTER_AUTH_URL) throw new Error("BETTER_AUTH_URL is not set");
  const params = new URLSearchParams({
    client_id: env.STRIPE_CLIENT_ID,
    scope: STRIPE_AUDIT_SCOPE,
    response_type: "code",
    state,
    redirect_uri: `${env.BETTER_AUTH_URL}/audit/callback`,
  });
  return `${STRIPE_CONNECT_AUTHORIZE_URL}?${params.toString()}`;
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
