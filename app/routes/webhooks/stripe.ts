import { stripeWebhookRoute } from "~/lib/stripe/verified-event";
import { processConnectedWebhook } from "~/lib/webhooks/process";

// Connected-account Stripe webhook (/webhooks/stripe). Signature is verified with STRIPE_WEBHOOK_SECRET (constructEventAsync, Web Crypto). The event is then claimed + processed atomically through the per-account money-write DO (exactly-once on the webhook_events unique index). Response codes: 200 applied/duplicate/ignored (Stripe stops retrying); 400 bad signature / method; 500 processing error (Stripe retries; the batch is atomic + idempotent).
const route = stripeWebhookRoute({
  secretKey: "STRIPE_WEBHOOK_SECRET",
  // The Stripe App's own Connect endpoints, to this same URL. The app is published from its own Stripe account (a
  // Connect platform can't publish one), and an install sends its events to that account's endpoints
  // (docs.stripe.com/stripe-apps/handling-modes): the live one signs with STRIPE_APP_WEBHOOK_SECRET, the one in that
  // account's test mode with STRIPE_APP_TEST_WEBHOOK_SECRET, and the managed sandbox's with STRIPE_TEST_WEBHOOK_SECRET.
  // Test-mode and sandbox events are livemode false, and process routes them to an install that is not live only.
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
