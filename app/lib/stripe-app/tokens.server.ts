// THE STRIPE APP'S OAUTH TOKENS (docs.stripe.com/stripe-apps/api-authentication/oauth). A merchant approves the app
// on Stripe; Stripe sends the browser back to /stripe-app/installed with a one-time code (good for five minutes),
// which is exchanged here for an access token (good for one hour) and a refresh token (good for a year, and rolled
// by every refresh: the old one stops working). Both calls are made as the app's publishing account, with that
// account's secret key for the place the app was installed. Stripe has three such places and a key for each
// (docs.stripe.com/stripe-apps/api-authentication/oauth, "Exchange the authorization code"): live mode takes the
// account's live key, a merchant's test mode takes the account's test-mode key, and a merchant's sandbox takes the
// key of the app's managed sandbox.
//
// A connection keeps the three values as one sealed JSON string in stripe_connections.stripe_access_token, so a
// refresh is one compare-and-set write and key rotation re-seals it like any other token. Never log a token.

import { and, eq, isNull } from "drizzle-orm";
import type Stripe from "stripe";

import { getDb, stripeConnections } from "~/db";
import { getKeyStripe } from "~/lib/stripe/client";
import { decryptToken, encryptToken } from "~/lib/stripe/encryption";

/** The publishing account's three keys, by where an install lives. */
type PublisherKeyKind = "live" | "test" | "sandbox";
/** The order an install code is offered to them: a code is accepted only by the key of the place it was made in. */
const PUBLISHER_KEY_KINDS: readonly PublisherKeyKind[] = ["live", "test", "sandbox"];

/** What one install holds. `expiresAt` is epoch milliseconds. `key` is the publishing key that exchanged the code,
 *  which is the one that must refresh it; sets sealed before test mode was supported carry none. `publishableKey` is
 *  the `stripe_publishable_key` of the exchange or refresh response (not a secret; the connection's column holds the
 *  copy the pay page reads); sets sealed before it was kept carry none. */
export interface AppTokens {
  access: string;
  refresh: string;
  expiresAt: number;
  key?: PublisherKeyKind;
  publishableKey?: string;
}

/** Refresh this long before the access token expires, so a call never starts with one that is about to lapse. */
const REFRESH_MARGIN_MS = 60_000;
/** Stripe's access tokens last an hour; used only when a response does not say. */
const ACCESS_LIFETIME_MS = 3_600_000;

/** One of the publishing account's secret keys, or null when it is not configured. */
function publisherKey(env: Env, kind: PublisherKeyKind): string | null {
  if (kind === "live") return env.STRIPE_APP_LIVE_SECRET_KEY ?? null;
  if (kind === "test") return env.STRIPE_APP_TEST_SECRET_KEY ?? null;
  return env.STRIPE_TEST_SECRET_KEY ?? null;
}

const isKeyKind = (value: unknown): value is PublisherKeyKind =>
  (PUBLISHER_KEY_KINDS as readonly unknown[]).includes(value);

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
  const tokens: AppTokens = {
    access: parsed.access,
    refresh: parsed.refresh,
    expiresAt: parsed.expiresAt,
  };
  if (isKeyKind(parsed.key)) tokens.key = parsed.key;
  if (typeof parsed.publishableKey === "string" && parsed.publishableKey) {
    tokens.publishableKey = parsed.publishableKey;
  }
  return tokens;
}

/** `held` is the set being refreshed: a response that leaves out the publishable key keeps the one already known. */
function tokensFrom(
  token: Stripe.OAuthToken,
  now: number,
  key: PublisherKeyKind,
  held?: AppTokens,
): AppTokens {
  if (!token.access_token || !token.refresh_token) {
    throw new Error("Stripe OAuth token response missing a token");
  }
  const publishableKey = token.stripe_publishable_key || held?.publishableKey;
  return {
    access: token.access_token,
    refresh: token.refresh_token,
    expiresAt: now + ACCESS_LIFETIME_MS,
    key,
    ...(publishableKey ? { publishableKey } : {}),
  };
}

export interface AppInstallGrant {
  stripeUserId: string;
  livemode: boolean;
  tokens: AppTokens;
}

/**
 * Exchange the code Stripe sent back for the install's tokens. The code does not say where it was made, and the key
 * must match it, so each configured key is tried in turn: live, test mode, then the sandbox. A code made elsewhere is
 * refused by a key and accepted by the right one. Throws when none accepts it. The message carries no code or token,
 * so the callback can log it.
 */
export async function exchangeAppCode(
  env: Env,
  code: string,
  now = Date.now(),
): Promise<AppInstallGrant> {
  for (const kind of PUBLISHER_KEY_KINDS) {
    const key = publisherKey(env, kind);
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
      tokens: tokensFrom(token, now, kind),
    };
  }
  throw new Error("Stripe accepted the install code under no configured key");
}

async function refreshTokens(env: Env, livemode: boolean, held: AppTokens, now: number) {
  // A set sealed before the key was recorded came from the live key or the sandbox's, the two that existed then.
  const kind = held.key ?? (livemode ? "live" : "sandbox");
  const key = publisherKey(env, kind);
  if (!key) throw new Error("no publishing key for this mode");
  const token = await getKeyStripe(key).oauth.token({
    grant_type: "refresh_token",
    refresh_token: held.refresh,
  });
  return tokensFrom(token, now, kind, held);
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
 * Refresh the held set and write the new one, only where the row still holds the sealed value the caller read: a
 * refresh rolls the refresh token, so two calls refreshing at once leave one of them holding a dead one. The row's
 * publishable key is written in the same statement, and left as it was when Stripe sent none. Null when Stripe
 * refused or another call wrote first.
 */
async function rotateTokens(
  env: Env,
  c: AppCredential,
  held: AppTokens,
  now: number,
): Promise<AppTokens | null> {
  try {
    const next = await refreshTokens(env, c.livemode, held, now);
    const written = await getDb(env)
      .update(stripeConnections)
      .set({
        stripeAccessToken: await sealTokens(env, next),
        ...(next.publishableKey ? { stripePublishableKey: next.publishableKey } : {}),
      })
      .where(and(live(c), eq(stripeConnections.stripeAccessToken, c.stripeAccessToken)))
      .returning({ id: stripeConnections.id });
    return written.length > 0 ? next : null;
  } catch {
    // Another call may have refreshed first, which the row shows.
    return null;
  }
}

/** The row's own sealed set and publishable key, as another call's refresh left them. */
async function storedRow(env: Env, c: AppCredential) {
  const [row] = await getDb(env)
    .select({
      token: stripeConnections.stripeAccessToken,
      publishableKey: stripeConnections.stripePublishableKey,
    })
    .from(stripeConnections)
    .where(live(c))
    .limit(1);
  return row;
}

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
  const next = await rotateTokens(env, c, tokens, now);
  if (next) return next.access;
  const row = await storedRow(env, c);
  if (!row?.token || row.token === c.stripeAccessToken) throw new Error("app token refresh failed");
  const stored = await openTokens(env, row.token);
  if (stored.expiresAt - REFRESH_MARGIN_MS <= now) throw new Error("app token refresh failed");
  return stored.access;
}

/**
 * The install's publishable key when the connection has none stored: an install made before the key was kept. The
 * key comes only with a token response, so this refreshes the tokens now, expired or not, and the refresh writes it.
 * When another call refreshed first, its write is what is read. Null when Stripe sends none.
 */
export async function refreshPublishableKey(
  env: Env,
  c: AppCredential,
  now = Date.now(),
): Promise<string | null> {
  const next = await rotateTokens(env, c, await openTokens(env, c.stripeAccessToken), now);
  if (next) return next.publishableKey ?? null;
  return (await storedRow(env, c))?.publishableKey ?? null;
}
