import type Stripe from "stripe";

import { asId } from "~/lib/stripe/ids";
import { stripeMs } from "~/lib/stripe/time";
import { churnReasonOf, type ChurnReason } from "./mrr";
import { billingInterval, type BillingInterval } from "./signals";
import type { ScheduleTerms } from "./subscription-terms";
import type { RawDiscount } from "./sync-stripe-cache.server";

// Cuts a Stripe subscription down to what the Intelligence sync reads.

interface NarrowSubscriptionItem {
  priceId: string;
  productId: string | null;
  /** Null for a tiered price, whose amount depends on the quantity and is not in the list Stripe returns. */
  unitAmountCents: number | null;
  quantity: number;
  interval: BillingInterval;
  intervalCount: number;
  discounts: RawDiscount[];
}

export const ACTIVE_SUBSCRIPTION_STATUSES = new Set(["active", "trialing", "past_due"]);

/** Cut down as each page arrives, so expanded subscriptions are never held whole (the Worker's 128 MB). */
interface NarrowSubscription {
  status: Stripe.Subscription.Status;
  createdMs: number;
  currency: string;
  churnReason: ChurnReason;
  cancelAtMs: number | null;
  items: NarrowSubscriptionItem[];
  discounts: RawDiscount[];
  schedule: ScheduleTerms | null;
}

function narrowDiscounts(
  discounts: readonly (string | Stripe.Discount)[] | null | undefined,
): RawDiscount[] {
  const out: RawDiscount[] = [];
  for (const d of discounts ?? []) {
    if (typeof d === "string") continue;
    const coupon = d.source?.coupon;
    if (!coupon) continue;
    out.push({
      couponId: typeof coupon === "string" ? coupon : coupon.id,
      embedded: typeof coupon === "string" ? null : coupon,
      endMs: stripeMs(d.end),
    });
  }
  return out;
}

/** One comparable key (see nextScheduledChange in subscription-terms.ts). */
function phaseBillingKey(phase: Stripe.SubscriptionSchedule.Phase): string {
  const items = phase.items.map((i) => `${asId(i.price) ?? ""}x${i.quantity ?? 1}`).sort();
  const discounts = phase.discounts
    .map((d) => asId(d.coupon) || asId(d.discount) || asId(d.promotion_code) || "")
    .sort();
  return `${items.join(",")}|${discounts.join(",")}`;
}

function narrowSchedule(schedule: Stripe.Subscription["schedule"]): ScheduleTerms | null {
  if (!schedule || typeof schedule === "string") return null;
  return {
    status: schedule.status,
    endBehavior: schedule.end_behavior,
    phases: schedule.phases.map((p) => ({
      startMs: stripeMs(p.start_date),
      endMs: stripeMs(p.end_date),
      billingKey: phaseBillingKey(p),
    })),
  };
}

/** `unit_amount` is null for a price with a fraction of a cent, which only the decimal holds. */
function unitAmountOf(price: Stripe.Price): number | null {
  if (price.billing_scheme !== "tiered") {
    return Number(price.unit_amount_decimal ?? price.unit_amount ?? 0);
  }
  // Usage is not known here, and is not recurring.
  return price.recurring?.usage_type === "metered" ? 0 : null;
}

export function narrowSubscriptionForSync(sub: Stripe.Subscription): NarrowSubscription {
  return {
    status: sub.status,
    createdMs: stripeMs(sub.created),
    currency: sub.currency,
    churnReason: sub.status === "canceled" ? churnReasonOf(sub.cancellation_details?.reason) : null,
    cancelAtMs: stripeMs(sub.cancel_at),
    items: sub.items.data.map((item) => ({
      priceId: item.price.id,
      productId: asId(item.price.product) || null,
      unitAmountCents: unitAmountOf(item.price),
      quantity: item.quantity ?? 1,
      interval: billingInterval(item.price.recurring?.interval),
      intervalCount: Math.max(1, item.price.recurring?.interval_count ?? 1),
      discounts: narrowDiscounts(item.discounts),
    })),
    discounts: narrowDiscounts(sub.discounts),
    schedule: narrowSchedule(sub.schedule),
  };
}
