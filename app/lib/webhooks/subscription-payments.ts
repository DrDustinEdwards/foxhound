import { inList } from "@dustinedwards/site-runtime/d1";
import { errorMessage } from "@dustinedwards/site-runtime/log";
import { and, eq, exists, gte, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";

import { failedPayments, getDb, recoverySteps, webhookEvents } from "~/db";
import {
  FAILED_PAYMENT_STATUS_CANCELLED,
  FAILED_PAYMENT_STATUS_UNRECOVERED,
  LIVE_FAILED_PAYMENT_STATUSES,
} from "~/lib/constants";
import { KIND_HAND_PAID_INVOICE, KIND_INVOICE } from "~/lib/recovery/payment-kind";
import { asId } from "~/lib/stripe/ids";

import { requireConnectedStripe } from "./connected-reads";

// The failed payments of a subscription that ended. The churn questions (was this cancellation involuntary, was it
// chased a moment ago) are asked of that SUBSCRIPTION: a customer's other subscriptions, invoices and one-time payments
// go on as they were.

/** A subscription that ended, and where to read about it. */
export interface EndedSubscription {
  accountId: string;
  connectionId: string;
  customerId: string;
  subscriptionId: string;
}

/** The subscription in the stored event a payment was taken in from; null once the event has gone. */
const subscriptionInEvent = sql<
  string | null
>`json_extract(${webhookEvents.payload}, '$.data.object.parent.subscription_details.subscription')`;

/**
 * The subscription's failed payments matching every condition. A payment taken in before subscription_id was stored has
 * none, and neither has an invoice with no subscription, so for the customer's rows without one it is read from the
 * event the payment came in on, else from the invoice at Stripe. A row neither can place counts as this subscription's,
 * as every payment of the customer's did before the column was stored.
 */
async function paymentsOfSubscription(
  env: Env,
  ended: EndedSubscription,
  ...conditions: SQL[]
): Promise<string[]> {
  const { accountId, customerId, subscriptionId } = ended;
  const rows = await getDb(env)
    .select({
      id: failedPayments.id,
      invoiceId: failedPayments.stripeInvoiceId,
      subscriptionId: sql<
        string | null
      >`coalesce(${failedPayments.subscriptionId}, ${subscriptionInEvent})`,
    })
    .from(failedPayments)
    .leftJoin(
      webhookEvents,
      and(
        isNull(failedPayments.subscriptionId),
        eq(webhookEvents.stripeEventId, failedPayments.stripeEventId),
        eq(webhookEvents.accountId, failedPayments.accountId),
      ),
    )
    .where(
      and(
        eq(failedPayments.accountId, accountId),
        or(
          eq(failedPayments.subscriptionId, subscriptionId),
          and(
            isNull(failedPayments.subscriptionId),
            eq(failedPayments.stripeCustomerId, customerId),
            inArray(failedPayments.kind, [KIND_INVOICE, KIND_HAND_PAID_INVOICE]),
          ),
        ),
        ...conditions,
      ),
    );
  const ids: string[] = [];
  for (const row of rows) {
    const of = row.subscriptionId ?? (await subscriptionAtStripe(env, ended, row.invoiceId));
    if (of === subscriptionId) ids.push(row.id);
  }
  return ids;
}

/** The invoice's subscription at Stripe, null when it has none, or the ended one when it cannot be read. */
async function subscriptionAtStripe(
  env: Env,
  ended: EndedSubscription,
  invoiceId: string,
): Promise<string | null> {
  try {
    const stripe = await requireConnectedStripe(env, ended.connectionId);
    const invoice = await stripe.invoices.retrieve(invoiceId);
    return asId(invoice.parent?.subscription_details?.subscription);
  } catch (err) {
    console.error("payment subscription read failed:", errorMessage(err));
    return ended.subscriptionId;
  }
}

export function listActiveFailedPaymentIds(env: Env, ended: EndedSubscription): Promise<string[]> {
  return paymentsOfSubscription(
    env,
    ended,
    inArray(failedPayments.status, LIVE_FAILED_PAYMENT_STATUSES),
  );
}

const newCardChargeWaiting = and(
  isNotNull(recoverySteps.paymentMethodId),
  isNull(recoverySteps.executedAt),
  isNull(recoverySteps.result),
);

/** End the new-card charges still waiting on the subscription's payments whose sequence ran out. The payments stay
 *  failed_unrecovered: one the customer still pays by themselves is a recovery. A later card is refused at the charge,
 *  which reads the subscription (engine/retry-step.ts). */
export async function cancelWaitingNewCardCharges(
  env: Env,
  ended: EndedSubscription,
): Promise<void> {
  const db = getDb(env);
  const ids = await paymentsOfSubscription(
    env,
    ended,
    eq(failedPayments.status, FAILED_PAYMENT_STATUS_UNRECOVERED),
    exists(
      db
        .select({ one: sql`1` })
        .from(recoverySteps)
        .where(and(eq(recoverySteps.failedPaymentId, failedPayments.id), newCardChargeWaiting)),
    ),
  );
  if (ids.length === 0) return;
  await db
    .update(recoverySteps)
    .set({ result: FAILED_PAYMENT_STATUS_CANCELLED })
    .where(and(inList(recoverySteps.failedPaymentId, ids), newCardChargeWaiting));
}

export async function hasRecentlyResolvedFailedPayment(
  env: Env,
  ended: EndedSubscription,
  cutoffMs: number,
): Promise<boolean> {
  const ids = await paymentsOfSubscription(
    env,
    ended,
    inArray(failedPayments.status, [FAILED_PAYMENT_STATUS_CANCELLED, "recovered"]),
    gte(failedPayments.resolvedAt, new Date(cutoffMs)),
  );
  return ids.length > 0;
}
