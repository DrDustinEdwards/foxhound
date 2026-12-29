import { and, desc, eq, gte, inArray, lte, or, sql, type SQL } from "drizzle-orm";

import { failedPayments, getDb } from "~/db";
import { DAY_MS, RECOVERABLE_FAILED_PAYMENT_STATUSES } from "~/lib/constants";
import { ONE_TIME_KINDS } from "~/lib/recovery/payment-kind";

const oneTimeOf = (accountId: string, ...where: (SQL | undefined)[]) =>
  and(
    eq(failedPayments.accountId, accountId),
    inArray(failedPayments.kind, ONE_TIME_KINDS),
    ...where,
  );

const stillOwed = inArray(failedPayments.status, [...RECOVERABLE_FAILED_PAYMENT_STATUSES]);

/** How long after a failure an equal payment by the same customer counts as paying it: the week of emails plus one
 *  more. Past it, it is a new purchase, so a regular buyer's next order is never taken for the failed one. The
 *  PaymentIntent that failed recovers its own row at any time. */
export const SAME_PURCHASE_WINDOW_MS = 14 * DAY_MS;

/**
 * In any status: matched on the PaymentIntent that failed (stripe_invoice_id holds its id) or the one that paid it
 * (processor_payment_id). Invoice rows never match.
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
      oneTimeOf(
        accountId,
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

interface OneTimeCandidate {
  id: string;
  stripeCustomerId: string;
  customerEmail: string;
}

/** On the paying connection, newest first. Whose they are is pickSamePurchase's question. */
export async function findSameAmountOneTimes(
  env: Env,
  where: { accountId: string; connectionId: string },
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
      oneTimeOf(
        where.accountId,
        eq(failedPayments.stripeConnectionId, where.connectionId),
        stillOwed,
        eq(failedPayments.amountCents, paid.amountCents),
        eq(failedPayments.currency, paid.currency),
        lte(failedPayments.detectedAt, paid.paidAt),
        gte(failedPayments.detectedAt, new Date(paid.paidAt.getTime() - SAME_PURCHASE_WINDOW_MS)),
      ),
    )
    .orderBy(desc(failedPayments.detectedAt))
    .limit(20);
}

/** Failures one Stripe customer or email has open on a connection in the window, newest first, whatever their amount. */
export async function findPayerOneTimes(
  env: Env,
  where: { accountId: string; connectionId: string },
  payer: { customerId: string | null; email: string | null },
  paidAt: Date,
): Promise<{ id: string; status: string; paymentIntentId: string }[]> {
  const email = payer.email?.trim().toLowerCase();
  const theirs = or(
    payer.customerId ? eq(failedPayments.stripeCustomerId, payer.customerId) : undefined,
    email ? eq(sql`lower(${failedPayments.customerEmail})`, email) : undefined,
  );
  if (!theirs) return [];
  return getDb(env)
    .select({
      id: failedPayments.id,
      status: failedPayments.status,
      paymentIntentId: failedPayments.stripeInvoiceId,
    })
    .from(failedPayments)
    .where(
      oneTimeOf(
        where.accountId,
        eq(failedPayments.stripeConnectionId, where.connectionId),
        stillOwed,
        theirs,
        lte(failedPayments.detectedAt, paidAt),
        gte(failedPayments.detectedAt, new Date(paidAt.getTime() - SAME_PURCHASE_WINDOW_MS)),
      ),
    )
    .orderBy(desc(failedPayments.detectedAt))
    .limit(5);
}

/**
 * The newest for the same Stripe customer, else for the same email. A guest with neither matches nothing: an equal
 * amount alone never ties a payment to a person. Pure.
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

export function amountKey(amountCents: number, currency: string): string {
  return `${amountCents}:${currency.toLowerCase()}`;
}

export async function hasOpenOneTime(
  env: Env,
  where: { accountId: string; connectionId: string },
): Promise<boolean> {
  const rows = await getDb(env)
    .select({ id: failedPayments.id })
    .from(failedPayments)
    .where(
      oneTimeOf(
        where.accountId,
        eq(failedPayments.stripeConnectionId, where.connectionId),
        stillOwed,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** As amountKey keys. */
export async function openOneTimeAmounts(env: Env, accountId: string): Promise<Set<string>> {
  const rows = await getDb(env)
    .selectDistinct({ amountCents: failedPayments.amountCents, currency: failedPayments.currency })
    .from(failedPayments)
    .where(oneTimeOf(accountId, stillOwed));
  return new Set(rows.map((r) => amountKey(r.amountCents, r.currency)));
}
