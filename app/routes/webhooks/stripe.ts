import { stripeWebhookRoute } from "~/lib/stripe/verified-event";
import { processConnectedWebhook } from "~/lib/webhooks/process";

// Connected-account Stripe webhook. Events are claimed and processed atomically, exactly once per account (webhook_events unique index).
const route = stripeWebhookRoute({
  secretKey: "STRIPE_WEBHOOK_SECRET",
  // The Stripe App is published from its own Stripe account (a Connect platform can't publish one), and installs send events to that account's endpoints (docs.stripe.com/stripe-apps/handling-modes): live, test mode and managed sandbox each sign with their own secret. Test events are livemode false and reach only an install that is not live.
  alsoSecretKeys: [
    "STRIPE_APP_WEBHOOK_SECRET",
    "STRIPE_APP_TEST_WEBHOOK_SECRET",
    "STRIPE_TEST_WEBHOOK_SECRET",
  ],
  endpoint: "stripe-webhook",
  errorScope: "stripe-webhook-process",
  process: processConnectedWebhook,
});
export const loader = route.loader;
export const action = route.action;
