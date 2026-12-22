// Which card a retry would charge, and whether it is a new one. Mastercard forbids another authorization on an
// expired-card decline with the same PAN and expiry, and Visa expects updated details first, so an expired card's
// retry charges only when the card differs from the one last declined: a new expiry (Stripe's card updater) or a new
// number. A card the customer saved after a decline no retry can fix is held to the same test. Anything unreadable is
// treated as unchanged: the safe failure is a skipped retry, never a forbidden charge. Read-only; the charge is
// executeRetryStep's.

import { errorMessage } from "@dustinedwards/site-runtime/log";
import type Stripe from "stripe";

import { MAX_CARD_ATTEMPTS_PER_INVOICE } from "~/lib/constants";
import { stripeForConnection } from "~/lib/stripe/connection-client";
import { asId } from "~/lib/stripe/ids";
import { invoiceCharges, latestInvoiceCharge } from "~/lib/stripe/invoice-charge";
import type { RetryStepContext } from "./retry-step";

export function retryNeedsChangedCard(declineCategory: string): boolean {
  return declineCategory === "expired";
}

/** What identifies a card for the network rule: its fingerprint and its expiry. */
export interface CardSnapshot {
  fingerprint: string | null;
  expMonth: number | null;
  expYear: number | null;
}

export type CardChangeVerdict = "changed" | "unchanged" | "unverified";

/** True only when the current card provably differs from the declined one in number or expiry; a missing or
 *  unreadable side never counts as a change. Pure. */
export function cardChangedSinceDecline(
  declined: CardSnapshot | null,
  current: CardSnapshot | null,
): boolean {
  if (!declined || !current) return false;
  if (declined.fingerprint && current.fingerprint && declined.fingerprint !== current.fingerprint) {
    return true;
  }
  const expiryKnown =
    declined.expMonth != null &&
    declined.expYear != null &&
    current.expMonth != null &&
    current.expYear != null;
  return (
    expiryKnown && (declined.expMonth !== current.expMonth || declined.expYear !== current.expYear)
  );
}

/** The card last declined on this invoice, from the charge's own record (payment_method_details is fixed at
 *  charge time, so a card the updater changed later still shows the old expiry). */
async function declinedCard(
  stripe: Stripe,
  invoiceId: string,
): Promise<{ snapshot: CardSnapshot; paymentMethodId: string | null } | null> {
  const latest = await latestInvoiceCharge(stripe, invoiceId);
  if (!latest) return null;
  const { charge } = latest;
  const card = charge.payment_method_details?.card;
  if (!card) return null;
  return {
    snapshot: {
      fingerprint: card.fingerprint ?? null,
      expMonth: card.exp_month ?? null,
      expYear: card.exp_year ?? null,
    },
    paymentMethodId: asId(charge.payment_method),
  };
}

export interface ChargeMethodSources {
  invoiceDefault: string | null;
  subscription: string | Pick<Stripe.Subscription, "default_payment_method"> | null;
  customer: string | Stripe.Customer | Stripe.DeletedCustomer | null;
}

/** The payment method Stripe will charge: the invoice's default, else the subscription's, else the
 *  customer's, each read from Stripe only when every earlier one is empty. */
export async function chargePaymentMethodId(
  stripe: Stripe,
  sources: ChargeMethodSources,
): Promise<string | null> {
  if (sources.invoiceDefault) return sources.invoiceDefault;
  if (sources.subscription) {
    const subscription =
      typeof sources.subscription === "string"
        ? await stripe.subscriptions.retrieve(sources.subscription)
        : sources.subscription;
    const fromSubscription = asId(subscription.default_payment_method);
    if (fromSubscription) return fromSubscription;
  }
  if (sources.customer) {
    const customer =
      typeof sources.customer === "string"
        ? await stripe.customers.retrieve(sources.customer)
        : sources.customer;
    if (!customer.deleted) {
      const fromCustomer = asId(customer.invoice_settings?.default_payment_method);
      if (fromCustomer) return fromCustomer;
    }
  }
  return null;
}

/** The payment method Stripe would charge this invoice on now. */
export function invoiceChargeMethodId(
  stripe: Stripe,
  invoice: Stripe.Invoice,
): Promise<string | null> {
  return chargePaymentMethodId(stripe, {
    invoiceDefault: asId(invoice.default_payment_method),
    subscription: asId(invoice.parent?.subscription_details?.subscription),
    customer: asId(invoice.customer),
  });
}

/**
 * Whether the card about to be charged has been tried on this invoice as often as the networks allow. Stripe's
 * attempt_count (its own attempts, plus any it scheduled and never ran) and Foxhound's charges together are the most
 * it can be. Only when they reach the limit are the invoice's real charges read and counted by card number, so a
 * customer's new card starts from none.
 */
export async function cardAttemptsUsedUp(
  stripe: Stripe,
  invoice: Stripe.Invoice,
  ctx: Pick<RetryStepContext, "invoiceId" | "paymentMethodId" | "chargesMade">,
): Promise<boolean> {
  if ((invoice.attempt_count ?? 0) + (ctx.chargesMade ?? 0) < MAX_CARD_ATTEMPTS_PER_INVOICE) {
    return false;
  }
  const charges = await invoiceCharges(stripe, ctx.invoiceId);
  if (charges.length < MAX_CARD_ATTEMPTS_PER_INVOICE) return false;
  const methodId = ctx.paymentMethodId ?? (await invoiceChargeMethodId(stripe, invoice));
  // A card Foxhound cannot name (an old-style source) may be the one every charge was on.
  if (!methodId) return true;
  const number = (await stripe.paymentMethods.retrieve(methodId)).card?.fingerprint;
  const onThisCard = charges.filter(
    (charge) =>
      asId(charge.payment_method) === methodId ||
      (number && charge.payment_method_details?.card?.fingerprint === number),
  );
  return onThisCard.length >= MAX_CARD_ATTEMPTS_PER_INVOICE;
}

async function compareCardsWithClient(
  stripe: Stripe,
  { invoiceId, paymentMethodId }: RetryStepContext,
): Promise<CardChangeVerdict> {
  const declined = await declinedCard(stripe, invoiceId);
  // No card was ever declined here (there was none to charge, or it was a bank debit), so a saved one is new.
  if (!declined) return paymentMethodId ? "changed" : "unverified";
  const currentId =
    paymentMethodId ??
    (await invoiceChargeMethodId(stripe, await stripe.invoices.retrieve(invoiceId))) ??
    declined.paymentMethodId;
  if (!currentId) return "unverified";
  const pm = await stripe.paymentMethods.retrieve(currentId);
  if (!pm.card) return paymentMethodId ? "changed" : "unverified";
  const current: CardSnapshot = {
    fingerprint: pm.card.fingerprint ?? null,
    expMonth: pm.card.exp_month,
    expYear: pm.card.exp_year,
  };
  return cardChangedSinceDecline(declined.snapshot, current) ? "changed" : "unchanged";
}

/** The live check. Any read failure is "unverified", so the retry is skipped. */
export async function checkCardChanged(
  env: Env,
  ctx: RetryStepContext,
): Promise<CardChangeVerdict> {
  try {
    const stripe = await stripeForConnection(env, ctx.connection);
    if (!stripe) return "unverified";
    return await compareCardsWithClient(stripe, ctx);
  } catch (err) {
    console.error("retry card check failed:", errorMessage(err));
    return "unverified";
  }
}
