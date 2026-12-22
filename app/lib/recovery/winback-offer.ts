import type Stripe from "stripe";

import { HOUR_MS } from "~/lib/constants";
import { asId } from "~/lib/stripe/ids";
import { latestInvoiceCharge } from "~/lib/stripe/invoice-charge";

import { WINBACK_METADATA_KEY } from "./winback-metadata";

// Whether a canceled subscription may be offered again. A win-back button takes money, so it is offered only when
// Stripe's own record shows that the customer chose to leave something the merchant still sells. Read three times: when
// the subscription ends, before each email, and when the customer presses the button. Anything unclear is a no.

export type WinbackRefusal =
  | "opted_out"
  /** A failed payment, a dispute, or no reason given. */
  | "not_the_customer"
  /** Ended at once with no word from the customer, or before the date it was to end: the merchant's side ended it. */
  | "ended_by_merchant"
  /** Set to end when it was made, or on a date the merchant set. */
  | "fixed_term"
  /** The price or product is archived, or was made for one purchase, which Stripe marks inactive. */
  | "not_for_sale"
  /** The last payment was given back or disputed. */
  | "refunded"
  | "customer_deleted"
  /** The customer already has this again. */
  | "already_back";

/** How close two of Stripe's times are when one request set both. */
const SAME_TIME_S = HOUR_MS / 1000;

const isOff = (object: { metadata?: Stripe.Metadata | null }) =>
  object.metadata?.[WINBACK_METADATA_KEY]?.trim().toLowerCase() === "off";

/**
 * Why Stripe's record of the ending rules win-back out, or null. The event's request id is no help: a request ends a
 * subscription from the merchant's code, the Dashboard and the customer portal alike. What tells them apart is Stripe's
 * cancellation feedback, which only a customer gives, and a subscription left to run to the end of what was paid for.
 */
function endingRefusal(sub: Stripe.Subscription): WinbackRefusal | null {
  const details = sub.cancellation_details;
  if (details?.reason !== "cancellation_requested") return "not_the_customer";
  const { cancel_at: cancelAt, canceled_at: canceledAt, ended_at: endedAt } = sub;
  if (cancelAt && endedAt && endedAt < cancelAt - SAME_TIME_S) return "ended_by_merchant";
  if (details.feedback || details.feedback_option || details.comment) return null;
  if (!sub.cancel_at_period_end && !cancelAt) return "ended_by_merchant";
  if (sub.schedule || !canceledAt || canceledAt < sub.created + SAME_TIME_S) return "fixed_term";
  // On flexible billing the portal's end of period is a cancel_at; on classic billing a bare date is the merchant's.
  return sub.cancel_at_period_end || sub.billing_mode?.type === "flexible" ? null : "fixed_term";
}

/** The refusal a subscription itself carries, or null. Pure. A product is checked only when it is expanded, which an
 *  event's is not. */
export function winbackRefusal(sub: Stripe.Subscription): WinbackRefusal | null {
  if (isOff(sub)) return "opted_out";
  const ending = endingRefusal(sub);
  if (ending) return ending;
  const prices = sub.items.data.map((item) => item.price);
  if (prices.length === 0) return "not_for_sale";
  for (const price of prices) {
    const product = typeof price.product === "string" ? null : price.product;
    if (!price.active || product?.deleted || product?.active === false) return "not_for_sale";
    if (isOff(price) || (product && isOff(product))) return "opted_out";
  }
  return null;
}

export interface WinbackOffer {
  lineItems: Stripe.Checkout.SessionCreateParams.LineItem[];
  /** The ended subscription's own, so the merchant's system knows what the new one is for. */
  metadata: Stripe.Metadata;
  description: string | null;
}

/** What may be offered again, read from Stripe now. Throws when Stripe cannot be read. */
export async function readWinbackOffer(
  stripe: Stripe,
  subscriptionId: string,
): Promise<{ ok: true; offer: WinbackOffer } | { ok: false; refusal: WinbackRefusal }> {
  const sub = await stripe.subscriptions.retrieve(subscriptionId, {
    expand: ["customer", "items.data.price.product"],
  });
  const refusal = winbackRefusal(sub);
  if (refusal) return { ok: false, refusal };
  if (typeof sub.customer !== "string" && sub.customer.deleted) {
    return { ok: false, refusal: "customer_deleted" };
  }
  const items = sub.items.data;
  const current = await stripe.subscriptions.list({
    customer: asId(sub.customer) ?? undefined,
    price: items[0].price.id,
    status: "active",
    limit: 1,
  });
  if (current.data.length > 0) return { ok: false, refusal: "already_back" };
  const invoiceId = asId(sub.latest_invoice);
  const charge = invoiceId ? (await latestInvoiceCharge(stripe, invoiceId))?.charge : null;
  if (charge?.refunded || charge?.disputed) return { ok: false, refusal: "refunded" };
  return {
    ok: true,
    offer: {
      // Stripe refuses a quantity on a metered price.
      lineItems: items.map(({ price, quantity }) =>
        price.recurring?.usage_type === "metered"
          ? { price: price.id }
          : { price: price.id, quantity: quantity ?? 1 },
      ),
      metadata: sub.metadata,
      description: sub.description,
    },
  };
}
