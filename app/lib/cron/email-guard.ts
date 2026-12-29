import { and, eq } from "drizzle-orm";
import type Stripe from "stripe";

import { getDb, recoverySteps, stripeConnections } from "~/db";
import { resolveCheckoutDestination } from "~/lib/card-update/checkout-destination";
import { CLOSED_STATUSES } from "~/lib/card-update/payment-intent-state";
import { SEND_MAX_ATTEMPTS } from "~/lib/constants";
import { buildEmailStepPatch } from "~/lib/engine/execute-step";
import { subscriptionHasEnded } from "~/lib/engine/retry-step";
import { executeMoneyWrite } from "~/lib/money/execute";
import { buildStopRecoveryBatch } from "~/lib/recovery/manual-action-batches.server";
import { isOneTimePayment, KIND_PAYMENT } from "~/lib/recovery/payment-kind";
import {
  afterTransientFailureWith,
  EMAIL_SKIPPED_CHECKOUT_CLOSED,
  EMAIL_SKIPPED_UNCONFIRMED,
} from "~/lib/recovery/step-state";
import { canReachConnection, reachConnection } from "~/lib/stripe/connection-client";
import { connectionCredentialColumns } from "~/lib/stripe/connections.server";
import { findSettlingPayment, PAYING_CHARGE, settlementOf } from "~/lib/webhooks/one-time-reads";
import { storeOrderOf } from "~/lib/webhooks/store-order";
import { type PaidPayment, recordSettlement } from "~/lib/webhooks/recovery-write";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";

import { type DueStepRow, stepPendingCondition } from "./due-steps";
import { loadAlsoDue } from "./due-together";

export type Verdict =
  /** Still owed, and the customer has somewhere to pay it. */
  | { is: "owed" }
  /** The account unreachable, a failed read, or a payment settling or authorized. */
  | { is: "unconfirmed"; why: string }
  /** Paid with no event recorded yet. An invoice carries no payment here: its own event records who recovered it. */
  | { is: "paid"; payment: PaidPayment | null }
  | { is: "canceled" }
  | { is: "ended" }
  | { is: "closed" };

type OwedPayment = Pick<
  DueStepRow,
  | "kind"
  | "invoiceId"
  | "amountCents"
  | "currency"
  | "customerEmail"
  | "stripeCustomerId"
  | "detectedAt"
>;

/** Read as a retry reads it before a charge (engine/retry-step.ts). */
async function readInvoice(stripe: Stripe, invoiceId: string): Promise<Verdict> {
  const invoice = await stripe.invoices.retrieve(invoiceId);
  if (invoice.status === "paid") return { is: "paid", payment: null };
  if (invoice.status === "void") return { is: "canceled" };
  return (await subscriptionHasEnded(stripe, invoice)) ? { is: "ended" } : { is: "owed" };
}

/** /setup counts with this too (settings/start-check.server.ts). */
export async function readVerdict(stripe: Stripe, row: OwedPayment, now: Date): Promise<Verdict> {
  if (!isOneTimePayment(row.kind)) return readInvoice(stripe, row.invoiceId);
  // A one-time payment's row id is its PaymentIntent.
  const paymentIntent = await stripe.paymentIntents.retrieve(row.invoiceId, {
    expand: [PAYING_CHARGE],
  });
  if (paymentIntent.status === "succeeded") {
    return { is: "paid", payment: settlementOf(paymentIntent, now) };
  }
  if (paymentIntent.status === "canceled") {
    // Outside Checkout only the merchant cancels. A Checkout Session cancels its PaymentIntent on expiry, and the
    // customer is still written to while the email's page has somewhere to send them.
    if (row.kind === KIND_PAYMENT) return { is: "canceled" };
    const destination = await resolveCheckoutDestination({
      stripe,
      paymentIntentId: row.invoiceId,
      customerEmail: row.customerEmail,
      now: now.getTime(),
    });
    // A completed session whose authorization the merchant then voided.
    if (destination.kind === "paid") return { is: "canceled" };
    if (destination.kind === "unavailable") return { is: "closed" };
    // Deliberately falls through: still owed unless since paid another way.
  } else if (CLOSED_STATUSES.has(paymentIntent.status)) {
    return { is: "unconfirmed", why: `payment ${paymentIntent.status}` };
  }
  const payment = await findSettlingPayment(
    stripe,
    {
      paymentIntentId: row.invoiceId,
      amountCents: row.amountCents,
      currency: row.currency,
      customerId: row.stripeCustomerId || null,
      email: row.customerEmail,
      failedAt: row.detectedAt,
      order: storeOrderOf(paymentIntent),
    },
    now,
  );
  if (payment === "pending") return { is: "unconfirmed", why: "order payment pending" };
  if (payment === "refunded") return { is: "canceled" };
  return payment ? { is: "paid", payment } : { is: "owed" };
}

/**
 * Whether this email step is held this tick, so nobody is asked for a payment already made or that nobody can take.
 * EVERY TRUE ANSWER WRITES, so the step is never selected unchanged again (due-steps.ts, Termination):
 *   - paid: a one-time recovery is recorded as its missed event would have; a paid invoice waits for its event;
 *   - canceled or ended: the recovery is stopped;
 *   - closed: the remaining emails end, and the exhausted sweep settles it as not recovered;
 *   - unconfirmed: backoff, then ends unsent after SEND_MAX_ATTEMPTS. A late email costs less than a wrong one, and
 *     an unsent one less than a queue that never drains.
 */
export async function holdUnowedEmail(env: Env, row: DueStepRow, now: Date): Promise<boolean> {
  // Nothing is emailed with the switch off or in test mode.
  if (!row.liveSendsEnabled || row.connection?.livemode === false) return false;
  let verdict: Verdict;
  try {
    verdict = canReachConnection(row.connection)
      ? await readVerdict(await reachConnection(env, row.connection), row, now)
      : { is: "unconfirmed", why: "account unreachable" };
  } catch (err) {
    logEvent("payment_status_read_failed", { error: errorMessage(err) }, { level: "error" });
    verdict = { is: "unconfirmed", why: "Stripe could not be read" };
  }
  if (verdict.is === "owed") return false;

  const { accountId, failedPaymentId } = row;
  const db = getDb(env);
  if (verdict.is === "paid" && verdict.payment) {
    await recordSettlement(env, row, verdict.payment);
  } else if (verdict.is === "canceled" || verdict.is === "ended") {
    await executeMoneyWrite(env, {
      accountId,
      // Keyed by the step, not the payment, so an earlier stop's key cannot turn this one into a replay.
      idempotencyKey: `email-guard-stop:${failedPaymentId}:${row.stepId}`,
      build: (b) => buildStopRecoveryBatch(b, { accountId, failedPaymentId, now }),
    });
  } else if (verdict.is === "closed") {
    await db
      .update(recoverySteps)
      .set({ result: EMAIL_SKIPPED_CHECKOUT_CLOSED })
      .where(and(eq(recoverySteps.failedPaymentId, failedPaymentId), stepPendingCondition()));
  } else {
    const why = verdict.is === "paid" ? "the invoice is paid" : verdict.why;
    const patch = afterTransientFailureWith(row.attemptCount, why, now, {
      maxAttempts: SEND_MAX_ATTEMPTS,
      terminalResult: EMAIL_SKIPPED_UNCONFIRMED,
    });
    await db.batch([buildEmailStepPatch(db, row.stepId, patch)]);
  }
  return true;
}

/**
 * loadAlsoDue, less every payment Stripe no longer says is owed: only the carrying payment passes holdUnowedEmail, and
 * a late or lost event must not put a paid or voided invoice in the list. One that cannot be read is left out too, for
 * its own email and that email's own check.
 */
export const loadOwedAlsoDue: typeof loadAlsoDue = async (env, payment, key, now) => {
  const others = await loadAlsoDue(env, payment, key, now);
  if (others.length === 0) return others;
  try {
    const [connection] = await getDb(env)
      .select(connectionCredentialColumns)
      .from(stripeConnections)
      .where(eq(stripeConnections.id, key.stripeConnectionId))
      .limit(1);
    if (!canReachConnection(connection)) return [];
    const stripe = await reachConnection(env, connection);
    const owed = await Promise.all(
      others.map((other) =>
        readInvoice(stripe, other.invoiceId).then(
          (verdict) => verdict.is === "owed",
          () => false,
        ),
      ),
    );
    return others.filter((_, i) => owed[i]);
  } catch (err) {
    logEvent("payment_status_read_failed", { error: errorMessage(err) }, { level: "error" });
    return [];
  }
};
