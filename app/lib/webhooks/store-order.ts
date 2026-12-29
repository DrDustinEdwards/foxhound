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

export function isSameOrder(a: StoreOrder, b: StoreOrder): boolean {
  return a.orderId === b.orderId && a.siteUrl === b.siteUrl;
}
