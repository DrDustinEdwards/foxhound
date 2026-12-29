import { and, eq, gte, isNull, ne, not, or } from "drizzle-orm";
import { sha256Hex } from "@dustinedwards/site-runtime/encoding";
import { errorMessage } from "@dustinedwards/site-runtime/log";
import type Stripe from "stripe";

import { failedPayments, getDb, recoverySteps, stripeConnections } from "~/db";
import {
  CARD_UPDATE_TOKEN_MAX_AGE_MS,
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_UNRECOVERED,
} from "~/lib/constants";
import { invoiceChargeMethodId } from "~/lib/engine/card-change";
import { KIND_INVOICE } from "~/lib/recovery/payment-kind";
import { RETRY_NEW_CARD } from "~/lib/recovery/schedule";
import { STEP_CANCELLED } from "~/lib/recovery/step-state";
import { canReachConnection, reachConnection } from "~/lib/stripe/connection-client";
import { connectionCredentialColumns } from "~/lib/stripe/connections.server";
import { asId } from "~/lib/stripe/ids";
import { invoiceSubscription } from "~/lib/stripe/invoice-charge";
import type { CardChange } from "~/lib/webhooks/events";

import { neverStartedCondition, queryRunnableStep, stepPendingCondition } from "./due-steps";
import { runGuardedRetry } from "./recovery-tick";
import { checkTickGuards } from "./tick-guards";

// A card a customer newly saved is charged now, wherever they saved it: Foxhound's card page, Stripe's billing portal,
// or Stripe's card updater. The charge is a retry_new_card step of its own, run through the recovery tick's guarded
// retry, so it does not wait for, or need, a scheduled retry.
//   - Exactly once per payment and card: the step's id is made from both, so the card page and the customer.updated its
//     own save causes make one step and one Stripe idempotency key between them.
//   - A step left pending (the tick is off, the account is paused, recovery was never on, the worker died) is run by the
//     tick when it can be.
//   - Which payments: an active one. One whose sequence ran out within CARD_UPDATE_TOKEN_MAX_AGE_MS too, but only when
//     the customer gave the card for it on the card page, or while its subscription is past due: a customer who changes
//     their card for something else has not asked to pay an old invoice. One Stripe is still retrying is left to Stripe,
//     whose next attempt uses the new card and costs the merchant nothing.
//   - Never an invoice whose subscription has ended (engine/retry-step.ts reads it just before every charge).

/** The step's id for one payment and one card. A card the updater refreshed keeps its payment method id, so its number
 *  and expiry are part of it. */
async function newCardStepId(failedPaymentId: string, method: Stripe.PaymentMethod) {
  const { fingerprint, exp_month, exp_year } = method.card ?? {};
  const card = [failedPaymentId, method.id, fingerprint, exp_month, exp_year].join(":");
  return `newcard_${(await sha256Hex(card)).slice(0, 32)}`;
}

function openInvoicePayments(env: Env, accountId: string, stripeCustomerId: string, now: Date) {
  return getDb(env)
    .select({
      id: failedPayments.id,
      invoiceId: failedPayments.stripeInvoiceId,
      status: failedPayments.status,
      connection: connectionCredentialColumns,
    })
    .from(failedPayments)
    .innerJoin(stripeConnections, eq(stripeConnections.id, failedPayments.stripeConnectionId))
    .where(
      and(
        eq(failedPayments.accountId, accountId),
        eq(failedPayments.stripeCustomerId, stripeCustomerId),
        eq(failedPayments.kind, KIND_INVOICE),
        isNull(failedPayments.deletedAt),
        or(
          eq(failedPayments.status, FAILED_PAYMENT_STATUS_ACTIVE),
          and(
            eq(failedPayments.status, FAILED_PAYMENT_STATUS_UNRECOVERED),
            gte(failedPayments.resolvedAt, new Date(now.getTime() - CARD_UPDATE_TOKEN_MAX_AGE_MS)),
          ),
        ),
      ),
    );
}

/** The changed card, when this payment is still to be charged without being asked for and that is the card its invoice
 *  would now be charged on; else null. */
async function changedMethodFor(
  stripe: Stripe,
  payment: { invoiceId: string; status: string },
  change: CardChange,
): Promise<Stripe.PaymentMethod | null> {
  const invoice = await stripe.invoices.retrieve(payment.invoiceId);
  const subscriptionId = asId(invoice.parent?.subscription_details?.subscription);
  if (change.subscriptionId && change.subscriptionId !== subscriptionId) return null;
  if (
    payment.status === FAILED_PAYMENT_STATUS_UNRECOVERED &&
    (await invoiceSubscription(stripe, invoice))?.status !== "past_due"
  ) {
    return null;
  }
  const methodId = await invoiceChargeMethodId(stripe, invoice);
  if (!methodId || (change.paymentMethodId && methodId !== change.paymentMethodId)) return null;
  return stripe.paymentMethods.retrieve(methodId);
}

/** Charge a customer's open failed payments on their changed card. `forPaymentId` is the payment the customer gave it
 *  for, charged on that card whatever Stripe would pick. Never throws. Returns how many charges were tried. */
export async function chargeNewCard(
  env: Env,
  accountId: string,
  change: CardChange,
  forPaymentId?: string,
): Promise<number> {
  let attempted = 0;
  try {
    const now = new Date();
    const db = getDb(env);
    const { tickEnabled } = await checkTickGuards(env, accountId);
    for (const payment of await openInvoicePayments(env, accountId, change.customerId, now)) {
      try {
        if (!canReachConnection(payment.connection)) continue;
        const stripe = await reachConnection(env, payment.connection);
        const method =
          payment.id === forPaymentId && change.paymentMethodId
            ? await stripe.paymentMethods.retrieve(change.paymentMethodId)
            : await changedMethodFor(stripe, payment, change);
        if (!method) continue;
        const stepId = await newCardStepId(payment.id, method);
        const [, made] = await db.batch([
          // The customer replaced a card still waiting to be charged: only the newest is. The row stays, because its
          // charge may be at Stripe now and its result is written over this one.
          db
            .update(recoverySteps)
            .set({ result: STEP_CANCELLED })
            .where(
              and(
                eq(recoverySteps.failedPaymentId, payment.id),
                eq(recoverySteps.stepType, RETRY_NEW_CARD),
                ne(recoverySteps.id, stepId),
                stepPendingCondition(),
              ),
            ),
          db
            .insert(recoverySteps)
            .values({
              id: stepId,
              failedPaymentId: payment.id,
              accountId,
              stepType: RETRY_NEW_CARD,
              scheduledAt: now,
              paymentMethodId: method.id,
            })
            // A card saved again after another replaced it.
            .onConflictDoUpdate({
              target: recoverySteps.id,
              set: { result: null, scheduledAt: now },
              setWhere: and(
                isNull(recoverySteps.executedAt),
                eq(recoverySteps.result, STEP_CANCELLED),
              ),
            })
            .returning({ id: recoverySteps.id }),
        ]);
        // Another run made this step and owns its charge.
        if (made.length === 0 || !tickEnabled) continue;
        // Still pending: a later card may have cancelled this step since the batch made it.
        const row = await queryRunnableStep(
          db,
          accountId,
          stepId,
          and(not(neverStartedCondition()), stepPendingCondition()),
        );
        if (row && typeof (await runGuardedRetry(env, row, now)) === "object") attempted += 1;
      } catch (err) {
        console.error("new card charge failed:", payment.id, errorMessage(err));
      }
    }
  } catch (err) {
    console.error("new card lookup failed:", errorMessage(err));
  }
  return attempted;
}
