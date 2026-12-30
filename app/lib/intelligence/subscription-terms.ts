// Pure subscription-terms math: what an item bills once coupons apply, and what happens next.

import type Stripe from "stripe";

type CouponDuration = "once" | "repeating" | "forever";

export interface CouponTerms {
  percentOff: number | null;
  /** In the subscription's currency (the coupon's own or its currency_options entry); null when none there. */
  amountOffCents: number | null;
  duration: CouponDuration;
  appliesToProducts: string[] | null;
}

export interface DiscountTerms {
  coupon: CouponTerms;
  endMs: number | null;
}

export interface ItemTerms {
  productId: string | null;
  unitAmountCents: number;
  quantity: number;
  discounts: DiscountTerms[];
}

/** What a tiered price bills for a quantity each period, before discounts. A flat amount is charged once per tier reached. */
export function tieredCents(
  price: Pick<Stripe.Price, "tiers" | "tiers_mode">,
  quantity: number,
): number {
  let from = 0;
  let total = 0;
  for (const tier of price.tiers ?? []) {
    const upTo = tier.up_to ?? Infinity;
    const cents = (units: number) =>
      Number(tier.unit_amount_decimal ?? 0) * units + Number(tier.flat_amount_decimal ?? 0);
    if (price.tiers_mode === "volume") {
      if (quantity <= upTo) return cents(quantity);
    } else if (quantity > from) {
      total += cents(Math.min(quantity, upTo) - from);
    }
    from = upTo;
  }
  return total;
}

/** `once` never recurs, so it is not MRR. */
function recurs(discount: DiscountTerms, nowMs: number): boolean {
  if (discount.coupon.duration === "once") return false;
  if (discount.coupon.duration === "repeating")
    return discount.endMs === null || discount.endMs > nowMs;
  return true;
}

function appliesTo(coupon: CouponTerms, productId: string | null): boolean {
  if (!coupon.appliesToProducts) return true;
  return productId !== null && coupon.appliesToProducts.includes(productId);
}

/** Item discounts first, then each subscription discount over the items its coupon covers: a percent off each, an
 *  amount off shared in proportion and never below zero, as Stripe applies them on the invoice. */
export function discountedItemCents(
  items: readonly ItemTerms[],
  subscriptionDiscounts: readonly DiscountTerms[],
  nowMs: number,
): number[] {
  const cents = items.map((item) => {
    let amount = item.unitAmountCents * item.quantity;
    for (const d of item.discounts) {
      if (!recurs(d, nowMs) || !appliesTo(d.coupon, item.productId)) continue;
      if (d.coupon.percentOff !== null) amount *= 1 - d.coupon.percentOff / 100;
      else if (d.coupon.amountOffCents !== null) amount -= d.coupon.amountOffCents;
      amount = Math.max(0, amount);
    }
    return amount;
  });

  for (const d of subscriptionDiscounts) {
    if (!recurs(d, nowMs)) continue;
    const covered = items
      .map((item, i) => (appliesTo(d.coupon, item.productId) ? i : -1))
      .filter((i) => i >= 0);
    if (d.coupon.percentOff !== null) {
      for (const i of covered) cents[i] *= 1 - d.coupon.percentOff / 100;
    } else if (d.coupon.amountOffCents !== null) {
      const total = covered.reduce((sum, i) => sum + cents[i], 0);
      if (total <= 0) continue;
      const kept = Math.max(0, total - d.coupon.amountOffCents) / total;
      for (const i of covered) cents[i] *= kept;
    }
  }
  return cents;
}

type ScheduledChangeKind = "change" | "cancel";

export interface ScheduledChange {
  kind: ScheduledChangeKind;
  atMs: number;
}

interface SchedulePhaseTerms {
  startMs: number;
  endMs: number;
  /** Equal keys bill the same. */
  billingKey: string;
}

export interface ScheduleTerms {
  status: string;
  endBehavior: string;
  phases: SchedulePhaseTerms[];
}

/** The first upcoming phase that bills differently is a change on its start; failing that, a schedule ending by
 *  canceling cancels at its last phase's end. A renewal on the same terms is not a change. */
export function nextScheduledChange(
  schedule: ScheduleTerms,
  nowMs: number,
): ScheduledChange | null {
  if (schedule.status !== "active" && schedule.status !== "not_started") return null;
  const phases = [...schedule.phases].sort((a, b) => a.startMs - b.startMs);
  for (let i = 0; i < phases.length; i++) {
    const phase = phases[i];
    if (phase.startMs <= nowMs) continue;
    const before = phases[i - 1];
    if (!before || before.billingKey !== phase.billingKey)
      return { kind: "change", atMs: phase.startMs };
  }
  const last = phases[phases.length - 1];
  if (schedule.endBehavior === "cancel" && last && last.endMs > nowMs)
    return { kind: "cancel", atMs: last.endMs };
  return null;
}

export function earliestScheduledChange(
  changes: readonly (ScheduledChange | null)[],
): ScheduledChange | null {
  let first: ScheduledChange | null = null;
  for (const c of changes) if (c && (!first || c.atMs < first.atMs)) first = c;
  return first;
}
