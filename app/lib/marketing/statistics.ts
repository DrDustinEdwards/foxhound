// Third-party statistics and their sources. Every statistic on a marketing surface carries an exact URL (a page, not a bare
// domain like "stripe.com/blog"), or it comes out. The quoted sentences: stripe.com/billing "recover 55% of failed payments on
// average"; the Smart Retries post "Twenty-five percent of lapsed subscriptions are purely due to payment failures" (1 in 4) and
// "recovered by Stripe tools,
// continue on average for seven more" months.

/** The exact pages behind the marketing statistics: a reader must be able to land on the sentence being quoted. */
export const STAT_SOURCES = {
  stripeBilling: "https://stripe.com/billing",
  stripeSmartRetries: "https://stripe.com/blog/how-we-built-it-smart-retries",
} as const;

/** Stripe's own recovery rate, the number the "and the rest" argument hangs on. */
export const STRIPE_RECOVERY_RATE_PERCENT = 55;

/** The share Stripe's own tools do NOT recover, derived so the two can never be edited apart. */
export const STRIPE_UNRECOVERED_RATE_PERCENT = 100 - STRIPE_RECOVERY_RATE_PERCENT;

/** Stripe's "Twenty-five percent of lapsed subscriptions are purely due to payment failures" (1 in 4; post dated 2024-01-23). */
export const STRIPE_LAPSED_PAYMENT_FAILURE_PERCENT = 25;

/** Stripe's "continue on average for seven more months" for subscriptions recovered by its tools. */
export const STRIPE_RECOVERED_MONTHS = 7;
