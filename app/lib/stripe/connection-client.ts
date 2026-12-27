import type Stripe from "stripe";

import { currentAccessToken } from "~/lib/stripe-app/tokens.server";
import { getConnectedStripe } from "~/lib/stripe/client";
import { decryptToken } from "~/lib/stripe/encryption";

/** What reaching one stripe_connections row takes: its columns of the same names. */
export interface ConnectionCredential {
  kind: "oauth" | "app";
  stripeUserId: string;
  /** The ENCRYPTED token: Connect's access token, or an app install's sealed token set; null once cleared. */
  stripeAccessToken: string | null;
  livemode: boolean;
}

/** True when the connection can be reached at all: only with a token. */
export function canReachConnection(
  c: ConnectionCredential | null | undefined,
): c is ConnectionCredential & { stripeAccessToken: string } {
  return !!c && c.stripeAccessToken !== null;
}

/**
 * Null when the account cannot be reached. A Stripe App token expires hourly and is refreshed here. Decrypt and
 * refresh errors propagate. Never log a token.
 */
export async function stripeForConnection(
  env: Env,
  c: ConnectionCredential | null | undefined,
): Promise<Stripe | null> {
  if (!canReachConnection(c)) return null;
  if (c.kind === "oauth") return getConnectedStripe(await decryptToken(env, c.stripeAccessToken));
  return getConnectedStripe(await currentAccessToken(env, c));
}

/** Throws where stripeForConnection returns null. */
export async function reachConnection(env: Env, c: ConnectionCredential): Promise<Stripe> {
  const stripe = await stripeForConnection(env, c);
  if (!stripe) throw new Error("connection cannot be reached");
  return stripe;
}
