// THE STRIPE APP'S OAUTH TOKENS (docs.stripe.com/stripe-apps/api-authentication/oauth). A merchant approves the app
// on Stripe; Stripe sends the browser back to /stripe-app/installed with a one-time code (good for five minutes),
// which is exchanged here for an access token (good for one hour) and a refresh token (good for a year, and rolled
// by every refresh: the old one stops working). Both calls are made as the app's publishing account, with that
// account's secret key in the install's mode.
//
// A connection keeps the three values as one sealed JSON string in stripe_connections.stripe_access_token, so a
// refresh is one compare-and-set write and key rotation re-seals it like any other token. Never log a token.

import { and, eq, isNull } from "drizzle-orm";
import type Stripe from "stripe";

import { getDb, stripeConnections } from "~/db";
import { getKeyStripe } from "~/lib/stripe/client";
import { decryptToken, encryptToken } from "~/lib/stripe/encryption";

/** What one install holds. `expiresAt` is epoch milliseconds. */
export interface AppTokens {
  access: string;
  refresh: string;
  expiresAt: number;
}

/** Refresh this long before the access token expires, so a call never starts with one that is about to lapse. */
const REFRESH_MARGIN_MS = 60_000;
/** Stripe's access tokens last an hour; used only when a response does not say. */
const ACCESS_LIFETIME_MS = 3_600_000;

/** The publishing account's secret key for an install's mode: the live key, or the managed sandbox's. */
function publisherKey(env: Env, livemode: boolean): string | null {
  return (livemode ? env.STRIPE_APP_LIVE_SECRET_KEY : env.STRIPE_TEST_SECRET_KEY) ?? null;
}

export function sealTokens(env: Env, tokens: AppTokens): Promise<string> {
  return encryptToken(env, JSON.stringify(tokens));
}

export async function openTokens(env: Env, sealed: string): Promise<AppTokens> {
  const parsed = JSON.parse(await decryptToken(env, sealed)) as Partial<AppTokens>;
  if (
    typeof parsed.access !== "string" ||
    typeof parsed.refresh !== "string" ||
    typeof parsed.expiresAt !== "number"
  ) {
    throw new Error("stored app tokens are malformed");
  }
  return { access: parsed.access, refresh: parsed.refresh, expiresAt: parsed.expiresAt };
}

function tokensFrom(token: Stripe.OAuthToken, now: number): AppTokens {
  if (!token.access_token || !token.refresh_token) {
    throw new Error("Stripe OAuth token response missing a token");
  }
  return {
    access: token.access_token,
    refresh: token.refresh_token,
    expiresAt: now + ACCESS_LIFETIME_MS,
  };
}

export interface AppInstallGrant {
  stripeUserId: string;
  livemode: boolean;
  tokens: AppTokens;
}

/**
 * Exchange the code Stripe sent back for the install's tokens. The code does not say which mode it was made in, and
 * the key must match it, so the live key is tried first and the sandbox key second; a code made in the other mode is
 * refused by the first key and accepted by the second. Throws when neither accepts it. The message carries no code or
 * token, so the callback can log it.
 */
export async function exchangeAppCode(
  env: Env,
  code: string,
  now = Date.now(),
): Promise<AppInstallGrant> {
  for (const livemode of [true, false]) {
    const key = publisherKey(env, livemode);
    if (!key) continue;
    let token: Stripe.OAuthToken;
    try {
      token = await getKeyStripe(key).oauth.token({ grant_type: "authorization_code", code });
    } catch {
      continue;
    }
    if (!token.stripe_user_id)
      throw new Error("Stripe OAuth token response missing stripe_user_id");
    return {
      stripeUserId: token.stripe_user_id,
      livemode: token.livemode === true,
      tokens: tokensFrom(token, now),
    };
  }
  throw new Error("Stripe accepted the install code under neither key");
}

async function refreshTokens(env: Env, livemode: boolean, refresh: string, now: number) {
  const key = publisherKey(env, livemode);
  if (!key) throw new Error("no publishing key for this mode");
  const token = await getKeyStripe(key).oauth.token({
    grant_type: "refresh_token",
    refresh_token: refresh,
  });
  return tokensFrom(token, now);
}

/** What an app connection's client needs: its Stripe account and mode (one live connection each), and the sealed
 *  value it was read with. */
export interface AppCredential {
  stripeUserId: string;
  livemode: boolean;
  stripeAccessToken: string;
}

const live = (c: AppCredential) =>
  and(
    eq(stripeConnections.stripeUserId, c.stripeUserId),
    eq(stripeConnections.livemode, c.livemode),
    isNull(stripeConnections.disconnectedAt),
  );

/**
 * The access token to act with now. A token past its margin is refreshed, and the new set is written only where the
 * row still holds the sealed value this call read: a refresh rolls the refresh token, so two calls refreshing at once
 * leave one of them holding a dead one, and that one takes the winner's stored set instead.
 */
export async function currentAccessToken(
  env: Env,
  c: AppCredential,
  now = Date.now(),
): Promise<string> {
  const tokens = await openTokens(env, c.stripeAccessToken);
  if (tokens.expiresAt - REFRESH_MARGIN_MS > now) return tokens.access;
  const db = getDb(env);
  try {
    const next = await refreshTokens(env, c.livemode, tokens.refresh, now);
    const written = await db
      .update(stripeConnections)
      .set({ stripeAccessToken: await sealTokens(env, next) })
      .where(and(live(c), eq(stripeConnections.stripeAccessToken, c.stripeAccessToken)))
      .returning({ id: stripeConnections.id });
    if (written.length > 0) return next.access;
  } catch {
    // Fall through: another call may have refreshed first, which the row shows.
  }
  const [row] = await db
    .select({ token: stripeConnections.stripeAccessToken })
    .from(stripeConnections)
    .where(live(c))
    .limit(1);
  if (!row?.token || row.token === c.stripeAccessToken) throw new Error("app token refresh failed");
  const stored = await openTokens(env, row.token);
  if (stored.expiresAt - REFRESH_MARGIN_MS <= now) throw new Error("app token refresh failed");
  return stored.access;
}
