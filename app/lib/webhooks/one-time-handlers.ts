// One-time payment intents of the connected-account webhook: a payment with no invoice behind it failing, going
// through, or being canceled. Dispatched from process.ts.

import { eq } from "drizzle-orm";

import { accounts, getDb } from "~/db";
import {
  DAY_MS,
  FAILED_PAYMENT_STATUS_ACTIVE,
  RECOVERABLE_FAILED_PAYMENT_STATUSES,
} from "~/lib/constants";
import { executeMoneyWrite } from "~/lib/money/execute";
import { KIND_PAYMENT } from "~/lib/recovery/payment-kind";
import type { RecoveredChargeFee } from "~/lib/recovery/record-recovery";
import { errorMessage } from "@dustinedwards/site-runtime/log";

import { buildClaimOnlyBatch, buildIntakeBatch, buildInvoluntaryStopBatch } from "./batches";
import type { IntentOf, WebhookContext, WebhookOutcome } from "./handler-context";
import {
  findOneTimeByPaymentIntent,
  findSameAmountOneTimes,
  pickSamePurchase,
} from "./one-time-lookups";
import { readOneTimeFailure, readOneTimePayment } from "./one-time-reads";
import { bestDecline, recordRecovery } from "./recovery-handlers";

/** How old a one-time failure can be when Foxhound first sees it and still be emailed about. */
const ONE_TIME_FRESH_MS = 7 * DAY_MS;

/**
 * Claim an event that turned out not to be a one-time payment Foxhound holds, WITHOUT its payload: these events
 * arrive for every payment on the merchant's account, and a stranger's payment details are not kept for nothing.
 */
async function notOurs(ctx: WebhookContext, reason: string): Promise<WebhookOutcome> {
  const { applied } = await executeMoneyWrite(ctx.env, {
    accountId: ctx.accountId,
    idempotencyKey: ctx.idempotencyKey,
    build: (db) => buildClaimOnlyBatch(db, { ...ctx.claim, payload: {} }),
  });
  return applied ? { status: "ignored", reason } : { status: "duplicate" };
}

/** The account's "Email customers about failed one-time payments" switch. */
async function oneTimeEmailsEnabled(env: Env, accountId: string): Promise<boolean> {
  const [row] = await getDb(env)
    .select({ enabled: accounts.oneTimeEmailsEnabled })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  return row?.enabled ?? true;
}

// payment_intent.payment_failed. ONE ROW PER PAYMENTINTENT, EVER: a customer who tries a second card on the same
// payment, at the checkout or later from Foxhound's own page, fails the same PaymentIntent again, and that is the
// same debt, not a new one.
export async function handleOneTimeFailed(
  ctx: WebhookContext,
  intent: IntentOf<"one_time_failed">,
): Promise<WebhookOutcome> {
  const { env, event, receivedAt, accountId, connectionId, claim, idempotencyKey } = ctx;
  if (await findOneTimeByPaymentIntent(env, accountId, intent.paymentIntentId)) {
    return notOurs(ctx, "duplicate_attempt");
  }
  const failure = await readOneTimeFailure(env, connectionId, intent);
  if (failure.skip) return notOurs(ctx, failure.skip);
  const email = failure.email ?? "";
  // Recorded either way, so the merchant sees it. No sequence runs with nobody to write to, with the emails
  // switched off, or for a failure that is already old when Foxhound first hears of it (the 30 days of history
  // read when an account is linked): a customer is not written to about a purchase they gave up weeks ago.
  const stale = receivedAt.getTime() - event.created * 1000 > ONE_TIME_FRESH_MS;
  const noSequence = email === "" || stale || !(await oneTimeEmailsEnabled(env, accountId));
  const failedPaymentId = crypto.randomUUID();
  const { applied } = await executeMoneyWrite(env, {
    accountId,
    idempotencyKey,
    build: (db) =>
      buildIntakeBatch(db, {
        claim,
        failedPaymentId,
        accountId,
        stripeConnectionId: connectionId,
        stripeEventId: event.id,
        // The id the row is unique on while active: for a one-time payment, its PaymentIntent.
        invoiceId: intent.paymentIntentId,
        customerId: failure.customerId ?? "",
        subscriptionId: null,
        customerEmail: email,
        customerName: failure.name,
        amountCents: intent.amountCents,
        currency: intent.currency,
        paymentKind: failure.kind,
        ...bestDecline(intent.declineCode, failure.decline),
        detectedAt: receivedAt,
        startSequence: true,
        noSequence,
      }),
  });
  return applied ? { status: "applied" } : { status: "duplicate" };
}

/** The paying charge's fee for a payment already known to be ours. Best effort: the recovery never waits on it. */
async function chargeFeeOrNull(
  env: Env,
  connectionId: string,
  paymentIntentId: string,
): Promise<RecoveredChargeFee | null> {
  try {
    return (await readOneTimePayment(env, connectionId, paymentIntentId)).chargeFee;
  } catch (err) {
    console.error("one-time charge fee read failed:", errorMessage(err));
    return null;
  }
}

// payment_intent.succeeded, sent for EVERY payment on the account. It recovers a failed one-time payment in two
// cases: it is the PaymentIntent that failed, or it is the same customer paying the same amount another way (a new
// checkout, a new attempt on the merchant's site). The second is what stops Foxhound asking for money the customer
// has already paid. Whether a fee is owed is attribution's question, as for an invoice: a customer who never
// touched a Foxhound email is a free recovery.
export async function handleOneTimePaid(
  ctx: WebhookContext,
  intent: IntentOf<"one_time_paid">,
): Promise<WebhookOutcome> {
  const { env, receivedAt, accountId, connectionId } = ctx;
  const recoveredAt = intent.paidAt ?? receivedAt;
  const paid = { amountPaidCents: intent.amountCents, currency: intent.currency, recoveredAt };
  const own = await findOneTimeByPaymentIntent(env, accountId, intent.paymentIntentId);
  if (own) {
    if (!(RECOVERABLE_FAILED_PAYMENT_STATUSES as readonly string[]).includes(own.status)) {
      return notOurs(ctx, "already_recovered");
    }
    return recordRecovery(ctx, {
      ...paid,
      failedPaymentId: own.id,
      chargeFee: await chargeFeeOrNull(env, connectionId, intent.paymentIntentId),
    });
  }
  // THE PREFILTER IS A COST GUARD: no Stripe read unless a failed one-time payment of this exact amount is waiting.
  const candidates = await findSameAmountOneTimes(env, accountId, {
    amountCents: intent.amountCents,
    currency: intent.currency,
    paidAt: recoveredAt,
  });
  if (candidates.length === 0) return notOurs(ctx, "no_failed_payment");
  // Throws on a Stripe failure, so the event is redelivered: claiming it unread could leave a paid customer in an
  // email sequence.
  const payment = await readOneTimePayment(env, connectionId, intent.paymentIntentId);
  if (payment.paysInvoice) return notOurs(ctx, "invoice_payment");
  const failedPaymentId = pickSamePurchase(candidates, {
    customerId: intent.customerId,
    email: intent.customerEmail ?? payment.email,
  });
  if (!failedPaymentId) return notOurs(ctx, "no_failed_payment");
  return recordRecovery(ctx, {
    ...paid,
    failedPaymentId,
    chargeFee: payment.chargeFee,
    paidByPaymentIntentId: intent.paymentIntentId,
  });
}

// payment_intent.canceled: the merchant (or their integration) gave the payment up, so a live recovery for it stops.
// Only for a payment made outside Checkout. A Checkout Session cancels its PaymentIntent when it expires, a day
// after the customer left, and that customer can still be sent back to buy.
export async function handleOneTimeCanceled(
  ctx: WebhookContext,
  intent: IntentOf<"one_time_canceled">,
): Promise<WebhookOutcome> {
  const { env, receivedAt, accountId, claim, idempotencyKey } = ctx;
  const own = await findOneTimeByPaymentIntent(env, accountId, intent.paymentIntentId);
  if (!own || own.kind !== KIND_PAYMENT || own.status !== FAILED_PAYMENT_STATUS_ACTIVE) {
    return notOurs(ctx, own ? "nothing_to_stop" : "no_failed_payment");
  }
  const { applied } = await executeMoneyWrite(env, {
    accountId,
    idempotencyKey,
    build: (db) =>
      buildInvoluntaryStopBatch(db, {
        claim,
        accountId,
        failedPaymentIds: [own.id],
        now: receivedAt,
      }),
  });
  return applied ? { status: "applied" } : { status: "duplicate" };
}
