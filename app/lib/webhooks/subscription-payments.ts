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

// The failed payments of a subscription that ended. Churn questions are asked of that SUBSCRIPTION: the customer's
// other subscriptions, invoices and one-time payments go on.

export interface EndedSubscription {
  accountId: string;
  connectionId: string;
  customerId: string;
  subscriptionId: string;
}

/** Null once the event has gone. */
const subscriptionInEvent = sql<
  string | null
>`json_extract(${webhookEvents.payload}, '$.data.object.parent.subscription_details.subscription')`;

/**
 * A row may have no subscription_id (taken in before it was stored, or no subscription), so it is read from the intake
 * event, else from Stripe. A row neither can place counts as this subscription's.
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

/** Null when it has none; the ended one when it cannot be read. */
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

/** The payments stay failed_unrecovered: one the customer still pays is a recovery. A later card is refused at the
 *  charge (engine/retry-step.ts). */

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
