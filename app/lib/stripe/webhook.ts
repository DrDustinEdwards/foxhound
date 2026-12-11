import type Stripe from "stripe";

import { getStripe } from "./client";

// Stripe webhook signature verification. Each endpoint passes its own signing secret
// (verified-event.ts): /webhooks/stripe signs with STRIPE_WEBHOOK_SECRET and the Stripe App's,
// /webhooks/stripe-platform with STRIPE_PLATFORM_WEBHOOK_SECRET.
export async function constructStripeEvent(
  env: Env,
  payload: string,
  signatureHeader: string,
  signingSecret: string,
): Promise<Stripe.Event> {
  return getStripe(env).webhooks.constructEventAsync(payload, signatureHeader, signingSecret);
}
