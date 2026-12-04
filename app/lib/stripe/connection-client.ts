import type Stripe from "stripe";

import { getAccountStripe, getConnectedStripe } from "~/lib/stripe/client";
import { decryptToken } from "~/lib/stripe/encryption";

// The one way to a connected account's Stripe client, whichever way the account is attached.
/** What reaching one stripe_connections row takes: its columns of the same names. */
export interface ConnectionCredential {
  kind: "oauth" | "app";
  stripeUserId: string;
  /** The ENCRYPTED Connect OAuth token; null on an app install, or on a connection whose token was cleared. */
  stripeAccessToken: string | null;
  livemode: boolean;
}

/** True when the connection can be reached at all: an app install always, an OAuth connection only with a token. */
export function canReachConnection(
  c: ConnectionCredential | null | undefined,
): c is ConnectionCredential {
  return !!c && (c.kind === "app" || c.stripeAccessToken !== null);
}

/**
 * The Stripe client for a connected account, or null when it cannot be reached. An OAuth connection uses its own
 * decrypted token. A Stripe App install uses the key of the account that publishes the app, in the install's mode,
 * with the Stripe-Account header (docs.stripe.com/stripe-apps/build-backend). The app is published from its own
 * Stripe account, because a Connect platform can't publish one (docs.stripe.com/stripe-apps/create-app), so these
 * keys are not Foxhound's platform key. Decrypt errors propagate. Callers must never log a token.
 */
export async function stripeForConnection(
  env: Env,
  c: ConnectionCredential | null | undefined,
): Promise<Stripe | null> {
  if (!canReachConnection(c)) return null;
  if (c.kind === "oauth") return getConnectedStripe(await decryptToken(env, c.stripeAccessToken!));
  const key = c.livemode ? env.STRIPE_APP_LIVE_SECRET_KEY : env.STRIPE_TEST_SECRET_KEY;
  if (!key) return null;
  return getAccountStripe(key, c.stripeUserId);
}

/** stripeForConnection for a caller that already checked the connection: throws when it cannot be reached. */
export async function reachConnection(env: Env, c: ConnectionCredential): Promise<Stripe> {
  const stripe = await stripeForConnection(env, c);
  if (!stripe) throw new Error("connection cannot be reached");
  return stripe;
}
