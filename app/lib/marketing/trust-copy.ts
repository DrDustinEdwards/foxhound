// What Foxhound writes to a merchant's Stripe account and who receives merchant data, held once for every page
// that states them. The write list is checked against the code that calls Stripe on a connected account
// (engine/retry-step, card-update, win-back checkout, disputes, stripe/deauthorize-retry). Add a Stripe write
// there and it goes here.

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
  "never changes prices, products, or subscription plans, never charges a customer except by retrying a failed invoice or through a checkout or payment form the customer completes, and never reaches payouts or bank accounts";

export const SUBPROCESSORS = [
  { role: "AI service provider", name: "Anthropic" },
  { role: "Invoices and billing", name: "Stripe" },
  { role: "Website performance monitoring", name: "Sentry" },
  {
    role: "Cloud computing, database and file storage, email delivery, and website analytics",
    name: "Cloudflare",
  },
  {
    role: "Off-site backup storage, and email delivery (Amazon SES) for merchants who send from their own domain",
    name: "Amazon Web Services",
  },
  { role: "Sign-in, if you choose it", name: "Google" },
] as const;
