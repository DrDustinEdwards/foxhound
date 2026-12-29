import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import type Stripe from "stripe";

import { resolveCheckoutDestination } from "~/lib/card-update/checkout-destination";
import { CLOSED_STATUSES } from "~/lib/card-update/payment-intent-state";
import { purchaseName } from "~/lib/recovery/purchase";
import type { RecoveredChargeFee } from "~/lib/recovery/record-recovery";
import { KIND_CHECKOUT, KIND_PAYMENT, type PaymentKind } from "~/lib/recovery/payment-kind";
import { asId } from "~/lib/stripe/ids";
import { paysAnInvoice } from "~/lib/stripe/reads";
import { stripeDate } from "~/lib/stripe/time";

import {
  chargeFeeOf,
  declineFactsOf,
  requireConnectedStripe,
  type DeclineFacts,
} from "./connected-reads";
import { paidCents } from "./events";
import { amountKey, pickSamePurchase, SAME_PURCHASE_WINDOW_MS } from "./one-time-lookups";
import type { PaidPayment } from "./recovery-write";
import { isStoreSubscription, storeOrderOf, storePayUrlOf, type StoreOrder } from "./store-order";

// UNLIKE the invoice reads these THROW on any failure: taking an invoice's payment in as one-time would run two
// recoveries for one debt. A throw leaves the event unclaimed, so Stripe delivers it again.

export const PAYING_CHARGE = "latest_charge.balance_transaction";

function expandedCharge(paymentIntent: Stripe.PaymentIntent): Stripe.Charge | null {
  const charge = paymentIntent.latest_charge;
  return charge && typeof charge !== "string" ? charge : null;
}

type OneTimeFailure =
  | { skip: "invoice_payment" | "payment_closed" }
  | {
      skip: null;
      kind: PaymentKind;
      /** Null for any other payment. */
      paymentLinkId: string | null;
      customerId: string | null;
      email: string | null;
      name: string | null;
      /** What the Checkout Session sold; null without one. */
      purchase: string | null;
      decline: DeclineFacts | null;
      /** Stripe itself refused the attempt (Radar or a block rule): no bank ever saw it. */
      blocked: boolean;
      /** The store order the payment is for, when the store says. */
      order: StoreOrder | null;
      storeSubscription: boolean;
    };

/** Only a merchant's own cancel call sets these (docs.stripe.com/api/payment_intents/cancel). On a Checkout payment
 *  that means a voided authorization: nothing is left to pay. */
const MERCHANT_CANCELLATION_REASONS: ReadonlySet<string> = new Set([
  "abandoned",
  "duplicate",
  "fraudulent",
  "requested_by_customer",
]);

/**
 * Only a Checkout sale can still be finished: Stripe cancels its PaymentIntent when the session expires, and the
 * customer can be sent back. Any other canceled payment was given up by the merchant.
 */
async function canceledButPayable(
  stripe: Stripe,
  paymentIntent: Stripe.PaymentIntent,
  session: Stripe.Checkout.Session | null,
  now: Date,
): Promise<boolean> {
  if (!session) return false;
  if (MERCHANT_CANCELLATION_REASONS.has(paymentIntent.cancellation_reason ?? "")) return false;
  const destination = await resolveCheckoutDestination({
    stripe,
    paymentIntentId: paymentIntent.id,
    now: now.getTime(),
  });
  return destination.kind === "redirect";
}

/**
 * Skipped when it pays an invoice or is no longer payable (a late event, or the history read at link time). The email
 * is the first known of the event's, the session's, the charge's billing email and the customer's.
 */
export async function readOneTimeFailure(
  env: Env,
  connectionId: string,
  intent: { paymentIntentId: string; customerEmail: string | null; customerName: string | null },
  now: Date,
): Promise<OneTimeFailure> {
  const stripe = await requireConnectedStripe(env, connectionId);
  if (await paysAnInvoice(stripe, intent.paymentIntentId)) return { skip: "invoice_payment" };
  const paymentIntent = await stripe.paymentIntents.retrieve(intent.paymentIntentId, {
    expand: ["latest_charge"],
  });
  const canceled = paymentIntent.status === "canceled";
  if (!canceled && CLOSED_STATUSES.has(paymentIntent.status)) return { skip: "payment_closed" };
  const sessions = await stripe.checkout.sessions.list({
    payment_intent: intent.paymentIntentId,
    limit: 1,
    expand: ["data.line_items"],
  });
  const session = sessions.data[0] ?? null;
  if (canceled && !(await canceledButPayable(stripe, paymentIntent, session, now))) {
    return { skip: "payment_closed" };
  }
  const charge = expandedCharge(paymentIntent);
  const customerId = asId(paymentIntent.customer);
  let email =
    intent.customerEmail ??
    session?.customer_details?.email ??
    session?.customer_email ??
    charge?.billing_details?.email ??
    null;
  let name =
    intent.customerName ?? session?.customer_details?.name ?? charge?.billing_details?.name ?? null;
  if (customerId && (!email || !name)) {
    const customer = await stripe.customers.retrieve(customerId);
    if (!customer.deleted) {
      email = email ?? customer.email ?? null;
      name = name ?? customer.name ?? null;
    }
  }
  return {
    skip: null,
    kind: session ? KIND_CHECKOUT : KIND_PAYMENT,
    paymentLinkId: asId(session?.payment_link),
    customerId,
    email,
    name,
    purchase: purchaseName({ lines: session?.line_items?.data.map((line) => line.description) }),
    decline: charge ? declineFactsOf(paymentIntent, charge) : null,
    blocked: charge?.outcome?.type === "blocked",
    order: storeOrderOf(paymentIntent),
    // With the store's own page to send the shopper to, a subscription is recovered like any other order.
    storeSubscription: isStoreSubscription(paymentIntent) && !storePayUrlOf(paymentIntent),
  };
}

interface OneTimePayment {
  /** The payment pays an invoice, so it is not a one-time payment at all. */
  paysInvoice: boolean;
  /** The payer's email from the paying charge's billing details, null when it has none. */
  email: string | null;
  chargeFee: RecoveredChargeFee | null;
}

export async function readOneTimePayment(
  env: Env,
  connectionId: string,
  paymentIntentId: string,
): Promise<OneTimePayment> {
  const stripe = await requireConnectedStripe(env, connectionId);
  if (await paysAnInvoice(stripe, paymentIntentId)) {
    return { paysInvoice: true, email: null, chargeFee: null };
  }
  const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId, {
    expand: [PAYING_CHARGE],
  });
  const charge = expandedCharge(paymentIntent);
  return {
    paysInvoice: false,
    email: charge?.billing_details?.email ?? paymentIntent.receipt_email ?? null,
    chargeFee: charge ? chargeFeeOf(charge) : null,
  };
}

/** The store order each of `failed` was for, in the same order. Read from Stripe: the order is not kept on the row. */
export async function readFailedOrders<Row extends { paymentIntentId: string }>(
  env: Env,
  connectionId: string,
  failed: Row[],
): Promise<(Row & { order: StoreOrder })[]> {
  if (failed.length === 0) return [];
  const stripe = await requireConnectedStripe(env, connectionId);
  const found: (Row & { order: StoreOrder })[] = [];
  for (const row of failed) {
    try {
      const order = storeOrderOf(await stripe.paymentIntents.retrieve(row.paymentIntentId));
      if (order) found.push({ ...row, order });
    } catch (err) {
      // A row Stripe no longer has says nothing about its order, and would fail every redelivery.
      if ((err as { code?: string }).code !== "resource_missing") throw err;
    }
  }
  return found;
}

/** `paymentIntent` must have PAYING_CHARGE expanded. Pure. */
export function settlementOf(paymentIntent: Stripe.PaymentIntent, readAt: Date): PaidPayment {
  const charge = expandedCharge(paymentIntent);
  return {
    amountPaidCents: paidCents(paymentIntent),
    currency: paymentIntent.currency,
    recoveredAt: stripeDate(charge?.created) ?? readAt,
    chargeFee: charge ? chargeFeeOf(charge) : null,
  };
}

/** A value inside a double-quoted string of Stripe's search query language. */
const searchValue = (value: string) => value.replace(/["\\]/g, "\\$&");

/** What stands in place of a payment: one still clearing or awaiting capture, or one since refunded in full. */
export type OrderNotOwed = "pending" | "refunded";

const PENDING_STATUSES: ReadonlySet<string> = new Set(["processing", "requires_capture"]);

/** Stripe's refusals of search itself (the account's country, the key's permissions), which a retry does not change. */
const SEARCH_REFUSALS: ReadonlySet<string> = new Set([
  "StripeInvalidRequestError",
  "StripePermissionError",
]);

/**
 * A store retries an order on a new PaymentIntent, which may name another customer or another amount. Found by Stripe's
 * search, which runs behind: usually under a minute, longer in an outage. An account refused search gets the amount and
 * payer match alone.
 */
async function findOrderPayment(
  stripe: Stripe,
  paymentIntentId: string,
  order: StoreOrder,
): Promise<Stripe.PaymentIntent | OrderNotOwed | null> {
  const found: Stripe.PaymentIntent[] = [];
  try {
    // Every page: the attempt that was paid may be any of the order's.
    for await (const pi of stripe.paymentIntents.search({
      query: [
        `metadata["order_id"]:"${searchValue(order.orderId)}"`,
        `metadata["site_url"]:"${searchValue(order.siteUrl)}"`,
      ].join(" AND "),
      limit: 100,
      expand: [`data.${PAYING_CHARGE}`],
    })) {
      if (pi.id !== paymentIntentId && pi.created >= order.since) found.push(pi);
    }
  } catch (err) {
    if (!SEARCH_REFUSALS.has((err as { type?: string }).type ?? "")) throw err;
    logEvent("order_payment_search_refused", { error: errorMessage(err) }, { level: "warn" });
    return null;
  }
  const succeeded = found.filter((pi) => pi.status === "succeeded");
  const kept = succeeded.find((pi) => !expandedCharge(pi)?.refunded);
  if (kept) return kept;
  if (found.some((pi) => PENDING_STATUSES.has(pi.status))) return "pending";
  return succeeded.length > 0 ? "refunded" : null;
}

/** PaymentIntents read in one listing when looking for the payment that settled a failure. */
const SETTLING_PAYMENTS_READ = 100;

/**
 * Found on Stripe rather than by its event: another PaymentIntent for the same store order, else a later one of
 * the same amount by the same person, paying no invoice. Throws on a Stripe failure.
 */
export async function findSettlingPayment(
  stripe: Stripe,
  failure: {
    paymentIntentId: string;
    amountCents: number;
    currency: string;
    customerId: string | null;
    email: string;
    failedAt: Date;
    order: StoreOrder | null;
  },
  readAt: Date,
): Promise<PaidPayment | OrderNotOwed | null> {
  const retried = failure.order
    ? await findOrderPayment(stripe, failure.paymentIntentId, failure.order)
    : null;
  if (typeof retried === "string") return retried;
  if (retried) {
    return { ...settlementOf(retried, readAt), paidByPaymentIntentId: retried.id };
  }
  const page = await stripe.paymentIntents.list({
    created: {
      gte: Math.floor(failure.failedAt.getTime() / 1000),
      lte: Math.floor((failure.failedAt.getTime() + SAME_PURCHASE_WINDOW_MS) / 1000),
    },
    ...(failure.customerId ? { customer: failure.customerId } : {}),
    limit: SETTLING_PAYMENTS_READ,
    expand: [`data.${PAYING_CHARGE}`],
  });
  const owed = [
    {
      id: failure.paymentIntentId,
      stripeCustomerId: failure.customerId ?? "",
      customerEmail: failure.email,
    },
  ];
  for (const paymentIntent of page.data) {
    if (paymentIntent.id === failure.paymentIntentId || paymentIntent.status !== "succeeded")
      continue;
    // Paid and since given back in full settles nothing.
    if (expandedCharge(paymentIntent)?.refunded) continue;
    if (
      amountKey(paidCents(paymentIntent), paymentIntent.currency) !==
      amountKey(failure.amountCents, failure.currency)
    ) {
      continue;
    }
    const payer = {
      customerId: asId(paymentIntent.customer),
      email:
        paymentIntent.receipt_email ??
        expandedCharge(paymentIntent)?.billing_details?.email ??
        null,
    };
    if (!pickSamePurchase(owed, payer)) continue;
    if (await paysAnInvoice(stripe, paymentIntent.id)) continue;
    return { ...settlementOf(paymentIntent, readAt), paidByPaymentIntentId: paymentIntent.id };
  }
  return null;
}
