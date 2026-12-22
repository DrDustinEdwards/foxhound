import type Stripe from "stripe";

import { asId } from "./ids";
import { collectPaginated } from "./reads";

// The charges attempted on an invoice. Read-only.

/** The invoice's payment intents, newest first. */
async function invoicePaymentIntentIds(stripe: Stripe, invoiceId: string): Promise<string[]> {
  const payments = await collectPaginated(
    stripe.invoicePayments.list({ invoice: invoiceId }),
    (p) => ({
      created: p.created,
      paymentIntentId: asId(p.payment.payment_intent),
    }),
  );
  return payments
    .sort((a, b) => b.created - a.created)
    .flatMap((p) => (p.paymentIntentId ? [p.paymentIntentId] : []));
}

/**
 * The invoice a PaymentIntent paid, or null when it paid none. NOT invoices.search, which is eventually consistent: an
 * empty result could not tell "none" from "not indexed yet".
 */
export async function invoiceIdOfPaymentIntent(
  stripe: Stripe,
  paymentIntentId: string,
): Promise<string | null> {
  const results = await stripe.invoicePayments.list({
    payment: { type: "payment_intent", payment_intent: paymentIntentId },
    limit: 1,
  });
  return asId(results.data[0]?.invoice);
}

/** The invoice's subscription as it is now, or null when it has none. Throws when it cannot be read. */
export async function invoiceSubscription(
  stripe: Stripe,
  invoice: Stripe.Invoice,
): Promise<Stripe.Subscription | null> {
  const id = asId(invoice.parent?.subscription_details?.subscription);
  return id ? stripe.subscriptions.retrieve(id) : null;
}

/** Every charge attempted on the invoice, declined ones included. */
export async function invoiceCharges(stripe: Stripe, invoiceId: string): Promise<Stripe.Charge[]> {
  const charges: Stripe.Charge[] = [];
  for (const paymentIntent of await invoicePaymentIntentIds(stripe, invoiceId)) {
    charges.push(
      ...(await collectPaginated(
        stripe.charges.list({ payment_intent: paymentIntent, limit: 100 }),
        (charge) => charge,
      )),
    );
  }
  return charges;
}

/**
 * The newest payment intent on the invoice and its latest charge, or null when the invoice has no
 * payment intent or the charge is missing.
 */
export async function latestInvoiceCharge(
  stripe: Stripe,
  invoiceId: string,
  options: { balanceTransaction?: boolean } = {},
): Promise<{ paymentIntent: Stripe.PaymentIntent; charge: Stripe.Charge } | null> {
  const [latest] = await invoicePaymentIntentIds(stripe, invoiceId);
  if (!latest) return null;
  const paymentIntent = await stripe.paymentIntents.retrieve(latest, {
    expand: options.balanceTransaction
      ? ["latest_charge", "latest_charge.balance_transaction"]
      : ["latest_charge"],
  });
  const charge = paymentIntent.latest_charge;
  if (!charge || typeof charge === "string") return null;
  return { paymentIntent, charge };
}
