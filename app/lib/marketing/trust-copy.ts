// What Foxhound writes to a merchant's Stripe account, and who receives merchant data, held once for every page that states them (/privacy,
// /security, the home FAQ, features, docs, llms.txt and llms-full.txt). The write list is checked against the code that calls Stripe on a
// connected account: engine/retry-step (invoices.pay), card-update/service (checkout setup session, customers.update and
// subscriptions.update default_payment_method), recovery win-back checkout, disputes/submission (files.create, disputes.update),
// disputes/accept.server (disputes.close), disputes/fraud-warnings.server (refunds.create), card-update/one-time.server
// (paymentIntents.confirm) and stripe/deauthorize-retry.server (Connect OAuth deauthorize). Add a Stripe write there and it goes here.

// Each write Foxhound makes, rendered as a list by /security and as one sentence elsewhere.
export const STRIPE_WRITE_LIST = [
  "retrying payment on an invoice that has already failed",
  "setting the default payment method on a customer and their subscription after that customer updates their card",
  "opening a Stripe checkout when a customer updates their card or a former customer chooses to resubscribe",
  "submitting dispute evidence once someone on the team has approved it or auto-submit is on",
  "closing a dispute at Stripe when the owner chooses to accept it",
  'refunding a charge when the owner presses "Refund this charge" on an early fraud warning',
  "completing a failed one-time payment when the customer pays it on the Foxhound payment page",
  "for an account linked before the Foxhound Stripe App existed, revoking that older Stripe link when you disconnect",
];

export const STRIPE_WRITES = `${STRIPE_WRITE_LIST.slice(0, -1).join(", ")}, and, ${STRIPE_WRITE_LIST.at(-1)}`;

export const STRIPE_WRITES_LIMITS =
  "never changes prices, products or subscription plans, never charges a customer except by retrying a failed invoice or through a checkout or payment form the customer completes, and never reaches payouts or bank accounts";

// Rendered as a list by /privacy and as one sentence by /security.
export const SUBPROCESSORS = [
  { role: "AI Service Providers", name: "Anthropic" },
  { role: "Invoice and Billing", name: "Stripe" },
  { role: "Website Performance Monitoring", name: "Sentry" },
  {
    role: "Cloud Computing Services, Database and File Storage, Email Delivery, and Website Analytics",
    name: "Cloudflare",
  },
  {
    role: "Off-Site Backup Storage, and Email Delivery (Amazon SES) for merchants who send from their own domain",
    name: "Amazon Web Services",
  },
  { role: "Sign-In, if you choose it", name: "Google and Apple" },
] as const;
