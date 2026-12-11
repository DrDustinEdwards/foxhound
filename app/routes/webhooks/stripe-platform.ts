import { processPlatformWebhook } from "~/lib/billing/platform-webhook";
import { stripeWebhookRoute } from "~/lib/stripe/verified-event";

// Platform Stripe webhook (/webhooks/stripe-platform): Foxhound's OWN Stripe account, which bills
// the merchants. The claim and the billing_invoices status update commit as one atomic money-write
// batch, so a dispatch failure rolls the claim back too and Stripe's redelivery is a clean second
// attempt: this webhook is the only reconciler of platform invoice status, so a dropped invoice.paid
// would be permanent. 200 applied/duplicate/ignored; 400 bad signature; 500 processing error.
const route = stripeWebhookRoute({
  secretKey: "STRIPE_PLATFORM_WEBHOOK_SECRET",
  endpoint: "stripe-platform-webhook",
  errorScope: "stripe-platform-billing-dispatch",
  process: processPlatformWebhook,
});
export const loader = route.loader;
export const action = route.action;
