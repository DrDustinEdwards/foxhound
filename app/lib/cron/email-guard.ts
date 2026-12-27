import { and, eq } from "drizzle-orm";
import type Stripe from "stripe";

import { getDb, recoverySteps } from "~/db";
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
import { findSettlingPayment, PAYING_CHARGE, settlementOf } from "~/lib/webhooks/one-time-reads";
import { type PaidPayment, recordSettlement } from "~/lib/webhooks/recovery-write";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";

import { type DueStepRow, stepPendingCondition } from "./due-steps";

/** What Stripe says about a failed payment just before an email about it. */
export type Verdict =
  /** Still owed, and the customer has somewhere to pay it. */
  | { is: "owed" }
  /** Not known to be owed right now: the account unreachable, a failed read, a payment settling or authorized. */
  | { is: "unconfirmed"; why: string }
  /** Paid, by the PaymentIntent that failed or another way, and no event has recorded it. An invoice has no payment
   *  here: its own event records who recovered it. */
  | { is: "paid"; payment: PaidPayment | null }
  /** The merchant gave the payment up, or voided the invoice. */
  | { is: "canceled" }
  /** The invoice's subscription has ended, so the customer no longer has what it bills for. */
  | { is: "ended" }
  /** A Checkout payment whose checkout expired, with nothing left to send the customer back to. */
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

/** The invoice as a retry reads it before a charge (engine/retry-step.ts payInvoiceWithClient). */
async function readInvoice(stripe: Stripe, invoiceId: string): Promise<Verdict> {
  const invoice = await stripe.invoices.retrieve(invoiceId);
  if (invoice.status === "paid") return { is: "paid", payment: null };
  if (invoice.status === "void") return { is: "canceled" };
  return (await subscriptionHasEnded(stripe, invoice)) ? { is: "ended" } : { is: "owed" };
}

/** Whether a failed payment is still owed, read from Stripe. /setup counts with it (settings/start-check.server.ts). */
export async function readVerdict(stripe: Stripe, row: OwedPayment, now: Date): Promise<Verdict> {
  if (!isOneTimePayment(row.kind)) return readInvoice(stripe, row.invoiceId);
  // For a one-time payment the row's id is its PaymentIntent (failed_payments.stripe_invoice_id).
  const paymentIntent = await stripe.paymentIntents.retrieve(row.invoiceId, {
    expand: [PAYING_CHARGE],
  });
  if (paymentIntent.status === "succeeded") {
    return { is: "paid", payment: settlementOf(paymentIntent, now) };
  }
  if (paymentIntent.status === "canceled") {
    // A payment made outside Checkout is canceled only by the merchant. A Checkout Session cancels its
    // PaymentIntent when it expires, and the customer is still written to while the page the email opens has
    // somewhere to send them.
    if (row.kind === KIND_PAYMENT) return { is: "canceled" };
    const destination = await resolveCheckoutDestination({
      stripe,
      paymentIntentId: row.invoiceId,
      customerEmail: row.customerEmail,
      now: now.getTime(),
    });
    // "paid" here is a completed session whose authorization the merchant then voided.
    if (destination.kind === "paid") return { is: "canceled" };
    if (destination.kind === "unavailable") return { is: "closed" };
    // Left: a destination to send the customer to. On purpose this does not return here: the payment is still
    // owed unless the customer has since paid it another way, which the read below finds.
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
    },
    now,
  );
  return payment ? { is: "paid", payment } : { is: "owed" };
}

/**
 * Whether this email step is held this tick. A failed payment is read from Stripe before each email, so a customer
 * is never asked for a payment that has gone through or that nobody can take. EVERY TRUE ANSWER WRITES, so the step
 * is never selected unchanged again (due-steps.ts, Termination):
 *   - paid: a one-time payment's recovery is recorded, as its missed event would have recorded it; a paid invoice
 *     waits for its event as an unconfirmed one does;
 *   - canceled or ended: the recovery is stopped, as the event that says so stops it;
 *   - closed: the emails still to come end, and the tick's exhausted sweep settles the payment as not recovered;
 *   - unconfirmed: the step waits out a backoff, and after SEND_MAX_ATTEMPTS of them ends unsent. A late email
 *     costs less than a wrong one, and an email never sent costs less than a queue that never drains.
 */
export async function holdUnowedEmail(env: Env, row: DueStepRow, now: Date): Promise<boolean> {
  // Nothing is emailed with the switch off or on a test connection, so there is nothing to confirm.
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
      // Keyed by the step, not the payment: the stop is asked for once per step it holds, so a key kept from an
      // earlier stop of this payment can never turn this one into a replay that leaves the step pending.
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
