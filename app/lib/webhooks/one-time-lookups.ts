import { and, desc, eq, gte, inArray, lte, or } from "drizzle-orm";

import { failedPayments, getDb } from "~/db";
import { DAY_MS, RECOVERABLE_FAILED_PAYMENT_STATUSES } from "~/lib/constants";
import { KIND_CHECKOUT, KIND_PAYMENT } from "~/lib/recovery/payment-kind";

// The database side of one-time payment recovery: which failed_payments row a PaymentIntent belongs to.

const ONE_TIME_KINDS = [KIND_CHECKOUT, KIND_PAYMENT];

/** How long after a one-time payment failed a payment of the same amount by the same customer still counts as that
 *  payment being made: the week the three emails run, and one more for a customer acting on the last. Past it, an
 *  equal amount from the same customer is read as a new purchase, so a regular buyer's next order is never taken
 *  for the failed one being paid. The PaymentIntent that failed still recovers its own row at any time. */
const SAME_PURCHASE_WINDOW_MS = 14 * DAY_MS;

/**
 * The failed one-time payment a PaymentIntent belongs to, in any status: the PaymentIntent that failed
 * (stripe_invoice_id holds its id) or the one that later paid it (processor_payment_id). An invoice row never
 * matches: its ids are invoice ids.
 */
export async function findOneTimeByPaymentIntent(
  env: Env,
  accountId: string,
  paymentIntentId: string,
): Promise<{ id: string; status: string; kind: string } | null> {
  const rows = await getDb(env)
    .select({ id: failedPayments.id, status: failedPayments.status, kind: failedPayments.kind })
    .from(failedPayments)
    .where(
      and(
        eq(failedPayments.accountId, accountId),
        inArray(failedPayments.kind, ONE_TIME_KINDS),
        or(
          eq(failedPayments.stripeInvoiceId, paymentIntentId),
          eq(failedPayments.processorPaymentId, paymentIntentId),
        ),
      ),
    )
    .orderBy(desc(failedPayments.detectedAt))
    .limit(1);
  return rows[0] ?? null;
}

export interface OneTimeCandidate {
  id: string;
  stripeCustomerId: string;
  customerEmail: string;
}

/**
 * The failed one-time payments a payment of this amount could be the customer paying another way: same amount and
 * currency, still recoverable, failed before the payment and inside the window. Newest first. Whose they are is
 * pickSamePurchase's question.
 */
export async function findSameAmountOneTimes(
  env: Env,
  accountId: string,
  paid: { amountCents: number; currency: string; paidAt: Date },
): Promise<OneTimeCandidate[]> {
  return getDb(env)
    .select({
      id: failedPayments.id,
      stripeCustomerId: failedPayments.stripeCustomerId,
      customerEmail: failedPayments.customerEmail,
    })
    .from(failedPayments)
    .where(
      and(
        eq(failedPayments.accountId, accountId),
        inArray(failedPayments.kind, ONE_TIME_KINDS),
        inArray(failedPayments.status, [...RECOVERABLE_FAILED_PAYMENT_STATUSES]),
        eq(failedPayments.amountCents, paid.amountCents),
        eq(failedPayments.currency, paid.currency),
        lte(failedPayments.detectedAt, paid.paidAt),
        gte(failedPayments.detectedAt, new Date(paid.paidAt.getTime() - SAME_PURCHASE_WINDOW_MS)),
      ),
    )
    .orderBy(desc(failedPayments.detectedAt))
    .limit(20);
}

/**
 * Which candidate, if any, the payer's payment settles: the newest one for the same Stripe customer, else the
 * newest one with the same email address. A guest with no email on either side matches nothing: an equal amount
 * alone never ties a payment to a person. Pure.
 */
export function pickSamePurchase(
  candidates: OneTimeCandidate[],
  payer: { customerId: string | null; email: string | null },
): string | null {
  if (payer.customerId) {
    const byCustomer = candidates.find((c) => c.stripeCustomerId === payer.customerId);
    if (byCustomer) return byCustomer.id;
  }
  const email = payer.email?.trim().toLowerCase();
  if (!email) return null;
  return candidates.find((c) => c.customerEmail.trim().toLowerCase() === email)?.id ?? null;
}

/** An amount in a currency, as one comparable key. */
export function amountKey(amountCents: number, currency: string): string {
  return `${amountCents}:${currency.toLowerCase()}`;
}

/** The amounts of the account's failed one-time payments a later payment could still settle, as amountKey keys. */
export async function openOneTimeAmounts(env: Env, accountId: string): Promise<Set<string>> {
  const rows = await getDb(env)
    .selectDistinct({ amountCents: failedPayments.amountCents, currency: failedPayments.currency })
    .from(failedPayments)
    .where(
      and(
        eq(failedPayments.accountId, accountId),
        inArray(failedPayments.kind, ONE_TIME_KINDS),
        inArray(failedPayments.status, [...RECOVERABLE_FAILED_PAYMENT_STATUSES]),
      ),
    );
  return new Set(rows.map((r) => amountKey(r.amountCents, r.currency)));
}
