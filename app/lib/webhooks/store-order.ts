import type Stripe from "stripe";

/** A store's order, as WooCommerce's Stripe gateway names it on each PaymentIntent it makes for that order. */
export interface StoreOrder {
  siteUrl: string;
  orderId: string;
  /** When this PaymentIntent was made: an earlier payment on the order is not the debt it failed to pay. */
  since: number;
  /** Paid for a subscription. The gateway marks its own renewals this way too, so it need not be the shopper paying. */
  subscription: boolean;
  /** In `currency`'s smallest unit. */
  total: number;
  currency: string;
}

export function storeOrderOf(paymentIntent: Stripe.PaymentIntent): StoreOrder | null {
  const siteUrl = paymentIntent.metadata?.site_url;
  const orderId = paymentIntent.metadata?.order_id;
  if (!siteUrl || !orderId) return null;
  return {
    siteUrl,
    orderId,
    since: paymentIntent.created,
    subscription: paymentIntent.metadata?.payment_type === "recurring",
    total: paymentIntent.amount,
    currency: paymentIntent.currency,
  };
}

/**
 * The store's own page for paying this order, which the Foxhound plugin puts on the payment. https only. Only the
 * merchant's Stripe keys can write it, beside the store's address, so it is not held to that address: WordPress can
 * serve its checkout from another host.
 */
export function storePayUrlOf(paymentIntent: Stripe.PaymentIntent): string | null {
  const url = URL.parse(paymentIntent.metadata?.foxhound_pay_url ?? "");
  return storeOrderOf(paymentIntent) && url?.protocol === "https:" ? url.href : null;
}

/** WooCommerce's gateway marks every payment for a subscription "recurring", the renewals it charges itself included.
 *  Only the store can put a new card on the subscription, so paying here would leave the old one to fail again. */
export function isStoreSubscription(paymentIntent: Stripe.PaymentIntent): boolean {
  return storeOrderOf(paymentIntent)?.subscription ?? false;
}

export function isSameOrder(a: StoreOrder, b: StoreOrder): boolean {
  return a.orderId === b.orderId && a.siteUrl === b.siteUrl;
}

/**
 * Whether `paid` is likely the shopper starting `failed` over: another order on the same store whose total differs as a
 * coupon, shipping, or an item left out would make it. Under half is a small purchase beside the one still wanted. Never
 * for a subscription, whose renewals the store charges by itself.
 */
export function isAnotherTry(failed: StoreOrder, paid: StoreOrder): boolean {
  return (
    failed.siteUrl === paid.siteUrl &&
    !failed.subscription &&
    !paid.subscription &&
    paid.since >= failed.since &&
    paid.currency === failed.currency &&
    paid.total * 2 >= failed.total
  );
}
