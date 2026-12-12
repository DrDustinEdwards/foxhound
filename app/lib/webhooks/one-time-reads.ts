import type Stripe from "stripe";

import { resolveCheckoutDestination } from "~/lib/card-update/checkout-destination";
import { CLOSED_STATUSES } from "~/lib/card-update/payment-intent-state";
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

// The Stripe-side reads of one-time payment recovery. UNLIKE the invoice reads these THROW on any failure: whether a
// PaymentIntent has an invoice behind it is not in the event, and taking in an invoice's payment as a one-time one
// would run two recoveries for one debt. A throw leaves the event unclaimed, and Stripe delivers it again.

/** The expansion that carries the paying charge and what Stripe took from it. */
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
      /** The Payment Link the Checkout Session came from, null for any other payment. */
      paymentLinkId: string | null;
      customerId: string | null;
      email: string | null;
      name: string | null;
      decline: DeclineFacts | null;
      /** Stripe itself refused the attempt (Radar or a block rule): no bank ever saw it. */
      blocked: boolean;
    };

/** The cancellation reasons only a merchant's own cancel call sets (docs.stripe.com/api/payment_intents/cancel). A
 *  Checkout Session's PaymentIntent can be canceled that way only while it is requires_capture, an authorization the
 *  merchant then voided: nothing is left for the customer to pay. */
const MERCHANT_CANCELLATION_REASONS: ReadonlySet<string> = new Set([
  "abandoned",
  "duplicate",
  "fraudulent",
  "requested_by_customer",
]);

/**
 * Whether a CANCELED PaymentIntent is still a sale the customer can finish. Only a Checkout one can be: Stripe cancels
 * a Checkout Session's PaymentIntent when the session expires (the API refuses to cancel it directly unless it is
 * requires_capture, docs.stripe.com/api/payment_intents/cancel), and the customer can still be sent back to buy, the
 * way the email check before each send does it for a payment taken in live (cron/one-time-guard.ts): the session's
 * recovery URL, its Payment Link (shareable and payable again and again until the merchant deactivates it,
 * docs.stripe.com/payment-links/share) or its cancel_url. Any other
 * canceled payment was given up by the merchant, and is not taken in.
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
 * What a failed PaymentIntent is, read from the connected account: skipped when it pays an invoice or is no longer
 * payable (a late or redelivered event, or the history read when an account is linked), otherwise which kind of
 * one-time payment it is and who to write to. A Checkout payment whose session has since expired is still payable
 * while there is somewhere to send the customer (canceledButPayable). The email is the first known of: the event's
 * own, the Checkout Session's, the declined charge's billing email, the Stripe customer's.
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
    decline: charge ? declineFactsOf(paymentIntent, charge) : null,
    blocked: charge?.outcome?.type === "blocked",
  };
}

interface OneTimePayment {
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

/** A succeeded PaymentIntent read with PAYING_CHARGE expanded, as a recovery. Pure. */
export function settlementOf(paymentIntent: Stripe.PaymentIntent, readAt: Date): PaidPayment {
  const charge = expandedCharge(paymentIntent);
  return {
    amountPaidCents: paidCents(paymentIntent),
    currency: paymentIntent.currency,
    recoveredAt: stripeDate(charge?.created) ?? readAt,
    chargeFee: charge ? chargeFeeOf(charge) : null,
  };
}

/** PaymentIntents read in one listing when looking for the payment that settled a failure. */
const SETTLING_PAYMENTS_READ = 100;

/**
 * The customer paying a failed one-time payment another way, found on Stripe rather than by its event: a succeeded
 * PaymentIntent made after the failure, for the same amount, by the same person (pickSamePurchase, the rule
 * handleOneTimePaid matches on), that pays no invoice. One listing of the newest SETTLING_PAYMENTS_READ
 * PaymentIntents since the failure, the customer's own when the failure has a Stripe customer. Throws on a Stripe
 * failure.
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
  },
  readAt: Date,
): Promise<PaidPayment | null> {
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
