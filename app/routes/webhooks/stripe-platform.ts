import { processPlatformWebhook } from "~/lib/billing/platform-webhook";
import { stripeWebhookRoute } from "~/lib/stripe/verified-event";

// Foxhound's OWN Stripe account, which bills the merchants. The claim and the billing_invoices update commit as one atomic batch, so a failure rolls the claim back and Stripe's redelivery retries: this webhook is the only reconciler of platform invoice status.
const route = stripeWebhookRoute({
  secretKey: "STRIPE_PLATFORM_WEBHOOK_SECRET",
  endpoint: "stripe-platform-webhook",
  errorScope: "stripe-platform-billing-dispatch",
  process: processPlatformWebhook,
});
export const loader = route.loader;
export const action = route.action;
