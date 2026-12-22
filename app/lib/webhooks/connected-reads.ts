import type Stripe from "stripe";
import { eq } from "drizzle-orm";
import { getDb, stripeConnections } from "~/db";
import { pickDeclineCode } from "~/lib/recovery/decline";
import { purchaseName } from "~/lib/recovery/purchase";
import type { RecoveredChargeFee } from "~/lib/recovery/record-recovery";
import { stripeForConnection } from "~/lib/stripe/connection-client";
import { connectionCredentialColumns } from "~/lib/stripe/connections.server";
import { latestInvoiceCharge } from "~/lib/stripe/invoice-charge";
import { errorMessage } from "@dustinedwards/site-runtime/log";

import type { ChargeFacts } from "./batches";

// The Stripe-side reads of the connected-account webhook processor, best effort unless noted.

interface ExpiringCard {
  expMonth: number;
  expYear: number;
  brand: string | null;
  last4: string | null;
}

/** The connected-account customer, for the email a win-back sequence needs. */
export async function resolveConnectedCustomer(
  env: Env,
  connectionId: string,
  stripeCustomerId: string,
): Promise<{ email: string | null; name: string | null } | null> {
  try {
    const stripe = await connectedStripeFor(env, connectionId);
    if (!stripe) return null;
    const customer = await stripe.customers.retrieve(stripeCustomerId);
    if (customer.deleted) return null;
    return { email: customer.email ?? null, name: customer.name ?? null };
  } catch {
    return null;
  }
}

/** The card behind a customer.updated, retrieving the payment method only when the event did not carry one. Null when there is no card (the caller claims and ignores). */
export async function resolveExpiringCard(
  env: Env,
  connectionId: string,
  intent: { card: ExpiringCard | null; paymentMethodId: string | null },
): Promise<ExpiringCard | null> {
  if (intent.card) return intent.card;
  if (!intent.paymentMethodId) return null;
  try {
    const stripe = await connectedStripeFor(env, connectionId);
    if (!stripe) return null;
    const pm = await stripe.paymentMethods.retrieve(intent.paymentMethodId);
    if (!pm.card?.exp_month || !pm.card?.exp_year) return null;
    return {
      expMonth: pm.card.exp_month,
      expYear: pm.card.exp_year,
      brand: pm.card.brand ?? null,
      last4: pm.card.last4 ?? null,
    };
  } catch (err) {
    // Loses one candidate; the nightly scan finds the card again.
    console.error("expiring-card payment method lookup failed:", errorMessage(err));
    return null;
  }
}

/** The connected account's Stripe client, or null when the connection cannot
 *  be reached. Decrypt and lookup errors propagate to the caller's catch. */
export async function connectedStripeFor(env: Env, connectionId: string) {
  const [connection] = await getDb(env)
    .select(connectionCredentialColumns)
    .from(stripeConnections)
    .where(eq(stripeConnections.id, connectionId))
    .limit(1);
  return stripeForConnection(env, connection);
}

/** The same client for a read that must not go on without it: throws when the connection cannot be reached. */
export async function requireConnectedStripe(env: Env, connectionId: string): Promise<Stripe> {
  const stripe = await connectedStripeFor(env, connectionId);
  if (!stripe) throw new Error("no stored access token for connection");
  return stripe;
}

/** What the declined charge says about a failure beyond the invoice event; Stripe fills each field per network and card. */
export interface DeclineFacts extends ChargeFacts {
  declineCode: string | null;
}

/** What intake reads from Stripe about a failure; each is null when it could not be read. */
export interface FailureFacts {
  decline: DeclineFacts | null;
  /** The invoice's status now: a late or redelivered payment_failed carries it as it was then. */
  invoiceStatus: string | null;
  /** The subscription's own description, when the merchant wrote one. */
  purchase: string | null;
}

/** The subscription behind an invoice, expanded with the invoice so the one read serves both. */
const INVOICE_SUBSCRIPTION = "parent.subscription_details.subscription";

function subscriptionPurchase(invoice: Stripe.Invoice): string | null {
  const subscription = invoice.parent?.subscription_details?.subscription;
  if (!subscription || typeof subscription === "string") return null;
  return purchaseName({ subscriptionDescription: subscription.description });
}

/** The decline facts of an invoice's latest charge, its current status and its subscription's name. Each is null on any failure (logged): intake is never blocked by a read. */
export async function resolveFailureFacts(
  env: Env,
  connectionId: string,
  invoiceId: string,
): Promise<FailureFacts> {
  let stripe: Stripe | null;
  try {
    stripe = await connectedStripeFor(env, connectionId);
  } catch (err) {
    console.error("intake connection read failed:", errorMessage(err));
    return { decline: null, invoiceStatus: null, purchase: null };
  }
  if (!stripe) return { decline: null, invoiceStatus: null, purchase: null };
  let invoiceStatus: string | null = null;
  let purchase: string | null = null;
  try {
    const invoice = await stripe.invoices.retrieve(invoiceId, { expand: [INVOICE_SUBSCRIPTION] });
    invoiceStatus = invoice.status ?? null;
    purchase = subscriptionPurchase(invoice);
  } catch (err) {
    console.error("intake invoice read failed:", errorMessage(err));
  }
  return { decline: await readDeclineFacts(stripe, invoiceId), invoiceStatus, purchase };
}

/** What a declined charge and its PaymentIntent say about the decline. Pure. */
export function declineFactsOf(
  paymentIntent: Stripe.PaymentIntent,
  charge: Stripe.Charge,
): DeclineFacts {
  const outcome = charge.outcome;
  const card = charge.payment_method_details?.card;
  return {
    declineCode: pickDeclineCode([
      paymentIntent.last_payment_error?.decline_code,
      outcome?.type === "issuer_declined" ? outcome.reason : null,
      charge.failure_code,
    ]),
    networkAdviceCode: outcome?.network_advice_code ?? null,
    networkDeclineCode: outcome?.network_decline_code ?? null,
    cardFunding: card?.funding ?? null,
    cardBrand: card?.brand ?? null,
    cardCountry: card?.country ?? null,
  };
}

async function readDeclineFacts(stripe: Stripe, invoiceId: string): Promise<DeclineFacts | null> {
  try {
    const latest = await latestInvoiceCharge(stripe, invoiceId);
    if (!latest) return null;
    return declineFactsOf(latest.paymentIntent, latest.charge);
  } catch (err) {
    console.error("intake decline facts read failed:", errorMessage(err));
    return null;
  }
}

/** The fee and net of a charge whose balance transaction was expanded, null while Stripe has not created it. Pure. */
export function chargeFeeOf(charge: Stripe.Charge): RecoveredChargeFee | null {
  const bt = charge.balance_transaction;
  if (!bt || typeof bt === "string") return null;
  return {
    stripeBalanceTransactionId: bt.id,
    stripeFeeCents: bt.fee,
    netAmountCents: bt.net,
    netCurrency: bt.currency,
  };
}

/** The fee and net of a paid invoice's charge. Null on any failure or while Stripe has no balance transaction: the recovery never waits on this read. */
export async function resolveRecoveredChargeFee(
  env: Env,
  connectionId: string,
  invoiceId: string,
): Promise<RecoveredChargeFee | null> {
  try {
    const stripe = await connectedStripeFor(env, connectionId);
    if (!stripe) return null;
    const latest = await latestInvoiceCharge(stripe, invoiceId, { balanceTransaction: true });
    return latest ? chargeFeeOf(latest.charge) : null;
  } catch (err) {
    console.error("recovered charge fee read failed:", errorMessage(err));
    return null;
  }
}
