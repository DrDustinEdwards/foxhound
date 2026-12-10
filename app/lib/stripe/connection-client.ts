import type Stripe from "stripe";

import { currentAccessToken } from "~/lib/stripe-app/tokens.server";
import { getConnectedStripe } from "~/lib/stripe/client";
import { decryptToken } from "~/lib/stripe/encryption";

// The one way to a connected account's Stripe client, whichever way the account is attached.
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
): c is ConnectionCredential {
  return !!c && c.stripeAccessToken !== null;
}

/**
 * The Stripe client for a connected account, or null when it cannot be reached. Both kinds act with a token the
 * merchant granted: Connect's access token, or a Stripe App install's, which expires hourly and is refreshed here
 * (app/lib/stripe-app/tokens.server.ts). Decrypt and refresh errors propagate. Callers must never log a token.
 */
export async function stripeForConnection(
  env: Env,
  c: ConnectionCredential | null | undefined,
): Promise<Stripe | null> {
  if (!canReachConnection(c)) return null;
  if (c.kind === "oauth") return getConnectedStripe(await decryptToken(env, c.stripeAccessToken!));
  return getConnectedStripe(
    await currentAccessToken(env, {
      stripeUserId: c.stripeUserId,
      livemode: c.livemode,
      stripeAccessToken: c.stripeAccessToken!,
    }),
  );
}

/** stripeForConnection for a caller that already checked the connection: throws when it cannot be reached. */
export async function reachConnection(env: Env, c: ConnectionCredential): Promise<Stripe> {
  const stripe = await stripeForConnection(env, c);
  if (!stripe) throw new Error("connection cannot be reached");
  return stripe;
}
