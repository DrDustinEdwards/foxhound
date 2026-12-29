import type Stripe from "stripe";

/** A store's order, as WooCommerce's Stripe gateway names it on each PaymentIntent it makes for that order. */
export interface StoreOrder {
  siteUrl: string;
  orderId: string;
  /** When this PaymentIntent was made: an earlier payment on the order is not the debt it failed to pay. */
  since: number;
}

export function storeOrderOf(paymentIntent: Stripe.PaymentIntent): StoreOrder | null {
  const siteUrl = paymentIntent.metadata?.site_url;
  const orderId = paymentIntent.metadata?.order_id;
  return siteUrl && orderId ? { siteUrl, orderId, since: paymentIntent.created } : null;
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
  return (
    storeOrderOf(paymentIntent) !== null && paymentIntent.metadata?.payment_type === "recurring"
  );
}

export function isSameOrder(a: StoreOrder, b: StoreOrder): boolean {
  return a.orderId === b.orderId && a.siteUrl === b.siteUrl;
}
