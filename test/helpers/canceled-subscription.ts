import type Stripe from "stripe";

const DAY_S = 86_400;
const CREATED = 1_780_000_000;
const PERIOD_END = CREATED + 60 * DAY_S;

/** A subscription its customer turned off in the portal and that then ran to the end of its period, on a price still
 *  on sale: what a win-back may offer again. */
export function canceledSubscription(overrides: object = {}): Stripe.Subscription {
  return {
    id: "sub_1",
    customer: "cus_1",
    status: "canceled",
    created: CREATED,
    canceled_at: CREATED + 40 * DAY_S,
    cancel_at: PERIOD_END,
    cancel_at_period_end: true,
    ended_at: PERIOD_END,
    schedule: null,
    billing_mode: { type: "classic" },
    cancellation_details: { reason: "cancellation_requested", feedback: null, comment: null },
    metadata: {},
    description: null,
    latest_invoice: null,
    items: { data: [{ quantity: 1, price: livePrice() }] },
    ...overrides,
  } as unknown as Stripe.Subscription;
}

export function livePrice(overrides: object = {}) {
  return {
    id: "price_pro",
    active: true,
    unit_amount: 4900,
    currency: "usd",
    recurring: { usage_type: "licensed" },
    metadata: {},
    product: { id: "prod_1", name: "Growth", active: true, metadata: {} },
    ...overrides,
  };
}

/** The Stripe reads a win-back offer makes, on a customer who has nothing else. */
export function offerReads(subscription: () => unknown) {
  return {
    subscriptions: {
      retrieve: async () => subscription(),
      list: async () => ({ data: [] as unknown[] }),
    },
  };
}
