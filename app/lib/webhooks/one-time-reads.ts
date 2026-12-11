import type Stripe from "stripe";

import type { RecoveredChargeFee } from "~/lib/recovery/record-recovery";
import { KIND_CHECKOUT, KIND_PAYMENT, type PaymentKind } from "~/lib/recovery/payment-kind";
import { asId } from "~/lib/stripe/ids";

import {
  chargeFeeOf,
  connectedStripeFor,
  declineFactsOf,
  type DeclineFacts,
} from "./connected-reads";

// The Stripe-side reads of one-time payment recovery. UNLIKE the invoice reads these THROW on any failure: whether a
// PaymentIntent has an invoice behind it is not in the event, and taking in an invoice's payment as a one-time one
// would run two recoveries for one debt. A throw leaves the event unclaimed, and Stripe delivers it again.

async function stripeFor(env: Env, connectionId: string): Promise<Stripe> {
  const stripe = await connectedStripeFor(env, connectionId);
  if (!stripe) throw new Error("no stored access token for connection");
  return stripe;
}

/** Whether the PaymentIntent pays an invoice. The invoice events own those. */
async function paysAnInvoice(stripe: Stripe, paymentIntentId: string): Promise<boolean> {
  const payments = await stripe.invoicePayments.list({
    payment: { type: "payment_intent", payment_intent: paymentIntentId },
    limit: 1,
  });
  return payments.data.length > 0;
}

function expandedCharge(paymentIntent: Stripe.PaymentIntent): Stripe.Charge | null {
  const charge = paymentIntent.latest_charge;
  return charge && typeof charge !== "string" ? charge : null;
}

/** PaymentIntent statuses with nothing left for a customer to pay. */
const CLOSED_STATUSES = new Set(["succeeded", "canceled", "processing", "requires_capture"]);

export type OneTimeFailure =
  | { skip: "invoice_payment" | "payment_closed" }
  | {
      skip: null;
      kind: PaymentKind;
      customerId: string | null;
      email: string | null;
      name: string | null;
      decline: DeclineFacts | null;
    };

/**
 * What a failed PaymentIntent is, read from the connected account: skipped when it pays an invoice or is no longer
 * payable (a late or redelivered event), otherwise which kind of one-time payment it is and who to write to. The
 * email is the first known of: the event's own, the Checkout Session's, the declined charge's billing email, the
 * Stripe customer's.
 */
export async function readOneTimeFailure(
  env: Env,
  connectionId: string,
  intent: { paymentIntentId: string; customerEmail: string | null; customerName: string | null },
): Promise<OneTimeFailure> {
  const stripe = await stripeFor(env, connectionId);
  if (await paysAnInvoice(stripe, intent.paymentIntentId)) return { skip: "invoice_payment" };
  const paymentIntent = await stripe.paymentIntents.retrieve(intent.paymentIntentId, {
    expand: ["latest_charge"],
  });
  if (CLOSED_STATUSES.has(paymentIntent.status)) return { skip: "payment_closed" };
  const sessions = await stripe.checkout.sessions.list({
    payment_intent: intent.paymentIntentId,
    limit: 1,
  });
  const session = sessions.data[0] ?? null;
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
    customerId,
    email,
    name,
    decline: charge ? declineFactsOf(paymentIntent, charge) : null,
  };
}

export interface OneTimePayment {
  /** The payment pays an invoice, so it is not a one-time payment at all. */
  paysInvoice: boolean;
  /** The payer's email from the paying charge's billing details, null when it has none. */
  email: string | null;
  chargeFee: RecoveredChargeFee | null;
}

/** What a successful PaymentIntent says about who paid and what Stripe took. */
export async function readOneTimePayment(
  env: Env,
  connectionId: string,
  paymentIntentId: string,
): Promise<OneTimePayment> {
  const stripe = await stripeFor(env, connectionId);
  if (await paysAnInvoice(stripe, paymentIntentId)) {
    return { paysInvoice: true, email: null, chargeFee: null };
  }
  const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId, {
    expand: ["latest_charge", "latest_charge.balance_transaction"],
  });
  const charge = expandedCharge(paymentIntent);
  return {
    paysInvoice: false,
    email: charge?.billing_details?.email ?? paymentIntent.receipt_email ?? null,
    chargeFee: charge ? chargeFeeOf(charge) : null,
  };
}
