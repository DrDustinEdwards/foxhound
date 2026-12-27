// THE STRIPE APP'S OAUTH TOKENS (docs.stripe.com/stripe-apps/api-authentication/oauth). The install's code (good for
// five minutes) is exchanged for an access token (an hour) and a refresh token (a year, rolled by every refresh).
// Both calls use the publishing account's secret key for the place the app was installed: live, the merchant's test
// mode, or a sandbox (the managed sandbox's key), per "Exchange the authorization code" on that page.
//
// A connection keeps the set as one sealed JSON string in stripe_connections.stripe_access_token, so a refresh is one
// write and key rotation re-seals it like any other token. Refreshes run one at a time per install. Never log a token.

import { and, eq } from "drizzle-orm";
import { logEvent } from "@dustinedwards/site-runtime/log";
import type Stripe from "stripe";

import { getDb, stripeConnections } from "~/db";
import { moneyWriterOf } from "~/lib/bindings.server";
import { INSTALL_PLACES, isInstallPlace, type InstallPlace } from "./install";
import { getKeyStripe } from "~/lib/stripe/client";
import { activeStripeAccountWhere } from "~/lib/stripe/connections.server";
import { decryptToken, encryptToken } from "~/lib/stripe/encryption";

/** `expiresAt` is epoch milliseconds. `key` is the place whose key exchanged the code and must refresh it. Sets sealed
 *  before either was kept carry no `key` or `publishableKey`. */
interface AppTokens {
  access: string;
  refresh: string;
  expiresAt: number;
  key?: InstallPlace;
  publishableKey?: string;
}

/** Refresh this long before the access token expires, so a call never starts with one that is about to lapse. */
const REFRESH_MARGIN_MS = 60_000;
/** Stripe's access tokens last an hour. */
const ACCESS_LIFETIME_MS = 3_600_000;

function publisherKey(env: Env, kind: InstallPlace): string | null {
  if (kind === "live") return env.STRIPE_APP_LIVE_SECRET_KEY ?? null;
  if (kind === "test") return env.STRIPE_APP_TEST_SECRET_KEY ?? null;
  return env.STRIPE_TEST_SECRET_KEY ?? null;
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
  const tokens: AppTokens = {
    access: parsed.access,
    refresh: parsed.refresh,
    expiresAt: parsed.expiresAt,
  };
  if (isInstallPlace(parsed.key)) tokens.key = parsed.key;
  if (typeof parsed.publishableKey === "string" && parsed.publishableKey) {
    tokens.publishableKey = parsed.publishableKey;
  }
  return tokens;
}

/** `held` is the set being refreshed: a response that leaves out the publishable key keeps the one already known. */
function tokensFrom(
  token: Stripe.OAuthToken,
  now: number,
  key: InstallPlace,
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

interface AppInstallGrant {
  stripeUserId: string;
  livemode: boolean;
  tokens: AppTokens;
}

/**
 * Exchange the install's code. The code does not say where it was made and the key must match it, so each configured
 * key is tried in turn. Throws when none accepts it, with a message that carries no code or token.
 */
export async function exchangeAppCode(
  env: Env,
  code: string,
  now = Date.now(),
): Promise<AppInstallGrant> {
  for (const kind of INSTALL_PLACES) {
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

/** `stripeAccessToken` is the sealed value as read. */
export interface AppCredential {
  stripeUserId: string;
  livemode: boolean;
  stripeAccessToken: string;
}

export interface RefreshedTokens {
  access: string;
  publishableKey: string | null;
}

const live = (c: AppCredential) => activeStripeAccountWhere(c.stripeUserId, c.livemode);

/**
 * Run only inside the install's Durable Object, one call at a time. The row is read again here, so a call that waited
 * behind another takes its result. `early` refreshes a set that has not lapsed and that no other call has rolled.
 * The write holds only where the row is unchanged, so a reinstall in between is not overwritten.
 */
export async function refreshStoredTokens(
  env: Env,
  c: AppCredential,
  now: number,
  early: boolean,
): Promise<RefreshedTokens> {
  const [row] = await getDb(env)
    .select({
      token: stripeConnections.stripeAccessToken,
      publishableKey: stripeConnections.stripePublishableKey,
    })
    .from(stripeConnections)
    .where(live(c))
    .limit(1);
  if (!row?.token) throw new Error("app token refresh failed: no connection");
  const held = await openTokens(env, row.token);
  if (held.expiresAt - REFRESH_MARGIN_MS > now && !(early && row.token === c.stripeAccessToken)) {
    return { access: held.access, publishableKey: row.publishableKey };
  }
  const next = await refreshTokens(env, c.livemode, held, now).catch((cause: unknown) => {
    // Stripe's error type and code only: its message can quote the token.
    const { type, code } = (cause ?? {}) as { type?: string; code?: string };
    logEvent("stripe_app_token_refresh_refused", { type, code }, { level: "warn" });
    throw new Error("app token refresh failed", { cause });
  });
  const written = await getDb(env)
    .update(stripeConnections)
    .set({
      stripeAccessToken: await sealTokens(env, next),
      ...(next.publishableKey ? { stripePublishableKey: next.publishableKey } : {}),
    })
    .where(and(live(c), eq(stripeConnections.stripeAccessToken, row.token)))
    .returning({ id: stripeConnections.id });
  // A reinstall wrote its own grant meanwhile: act with that one, not with a set nobody holds.
  if (written.length === 0) return refreshStoredTokens(env, c, now, false);
  return { access: next.access, publishableKey: next.publishableKey ?? row.publishableKey };
}

function refreshOneAtATime(env: Env, c: AppCredential, now: number, early: boolean) {
  const ns = moneyWriterOf(env);
  if (!ns) throw new Error("Durable Object binding 'MONEY_WRITER' is not available");
  const stub = ns.get(ns.idFromName(`app-token:${c.stripeUserId}:${c.livemode}`));
  return stub.refreshAppToken(c, now, early);
}

/** A token past its margin is refreshed first. */
export async function currentAccessToken(
  env: Env,
  c: AppCredential,
  now = Date.now(),
): Promise<string> {
  const tokens = await openTokens(env, c.stripeAccessToken);
  if (tokens.expiresAt - REFRESH_MARGIN_MS > now) return tokens.access;
  return (await refreshOneAtATime(env, c, now, false)).access;
}

/**
 * The publishable key of an install made before the key was kept. It comes only with a token response, so this
 * refreshes now, expired or not. Null when Stripe sends none or refuses.
 */
export async function refreshPublishableKey(
  env: Env,
  c: AppCredential,
  now = Date.now(),
): Promise<string | null> {
  try {
    return (await refreshOneAtATime(env, c, now, true)).publishableKey;
  } catch {
    return null;
  }
}
