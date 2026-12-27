import Stripe from "stripe";

import { STRIPE_API_VERSION } from "~/lib/stripe/constants";

// Clients are built per request so a key never leaves the code that holds it.
function stripeWithKey(key: string): Stripe {
  return new Stripe(key, {
    apiVersion: STRIPE_API_VERSION,
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 2,
    timeout: 30_000,
    appInfo: { name: "Foxhound" },
  });
}

export function getStripe(env: Env): Stripe {
  if (!env.STRIPE_SECRET_KEY) {
    throw new Error("STRIPE_SECRET_KEY is not set");
  }
  return stripeWithKey(env.STRIPE_SECRET_KEY);
}

/**
 * Standard Connect's access token is a full API key for that account, so no `stripeAccount` header is needed.
 * Never log it.
 */
export function getConnectedStripe(accessToken: string): Stripe {
  return stripeWithKey(accessToken);
}

/** The Stripe App's OAuth token calls are made as the app's publishing account, with no account header
 *  (docs.stripe.com/stripe-apps/api-authentication/oauth). */
export function getKeyStripe(key: string): Stripe {
  return stripeWithKey(key);
}
