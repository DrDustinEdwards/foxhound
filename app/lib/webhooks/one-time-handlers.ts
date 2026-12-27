// One-time payment intents of the connected-account webhook: a payment with no invoice behind it failing, going
// through, or being canceled. Dispatched from process.ts.

import { eq } from "drizzle-orm";

import { accounts, getDb } from "~/db";
import { readOverdueInvoice } from "~/lib/billing/overdue";
import {
  DAY_MS,
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_WAITING,
  RECOVERABLE_FAILED_PAYMENT_STATUSES,
  ONE_TIME_MAX_AGE_DAYS,
} from "~/lib/constants";
import { KIND_PAYMENT } from "~/lib/recovery/payment-kind";
import type { RecoveredChargeFee } from "~/lib/recovery/record-recovery";
import {
  EMAIL_SKIPPED_BILL_OVERDUE,
  EMAIL_SKIPPED_BLOCKED,
  EMAIL_SKIPPED_FRAUD_DECLINE,
} from "~/lib/recovery/step-state";
import { stripeDate } from "~/lib/stripe/time";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";

import { buildIntakeBatch } from "./batches";
import { requireConnectedStripe } from "./connected-reads";
import {
  claimOnly,
  commitBatch,
  type IntentOf,
  type WebhookContext,
  type WebhookOutcome,
  writeOutcome,
} from "./handler-context";
import { isDeletedCustomer } from "./customer-deleted";
import {
  findOneTimeByPaymentIntent,
  findSameAmountOneTimes,
  pickSamePurchase,
} from "./one-time-lookups";
import { buildOneTimeEmailCaps } from "./one-time-caps";
import { findSettlingPayment, readOneTimeFailure, readOneTimePayment } from "./one-time-reads";
import { bestDecline, intakeIdentity, stopRecovery } from "./recovery-handlers";
import { recordRecovery, recordSettlement } from "./recovery-write";

/** How old a one-time failure can be when Foxhound first sees it and still be emailed about. */
const ONE_TIME_FRESH_MS = ONE_TIME_MAX_AGE_DAYS * DAY_MS;

/** An event that turned out not to be a one-time payment Foxhound holds is claimed WITHOUT its payload: these events
 *  arrive for every payment on the merchant's account, and a stranger's payment details are not kept for nothing. */
const notOurs = (ctx: WebhookContext, reason: string) =>
  claimOnly(ctx, reason, { keepPayload: false });

/** The account's "Email customers about failed one-time payments" switch. */
async function oneTimeEmailsEnabled(env: Env, accountId: string): Promise<boolean> {
  const [row] = await getDb(env)
    .select({ enabled: accounts.oneTimeEmailsEnabled })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  return row?.enabled ?? true;
}

/** Why a failed payment with an address gets no emails: an attempt Stripe blocked, or a decline that reads as fraud.
 *  Neither is a customer who meant to pay and could not, and the address on it need not be the payer's own. */
function refusedReason(blocked: boolean, declineCategory: string): string | undefined {
  if (blocked) return EMAIL_SKIPPED_BLOCKED;
  return declineCategory === "fraud" ? EMAIL_SKIPPED_FRAUD_DECLINE : undefined;
}

// payment_intent.payment_failed. ONE ROW PER PAYMENTINTENT, EVER: a customer who tries a second card on the same
// payment, at the checkout or later from Foxhound's own page, fails the same PaymentIntent again, and that is the
// same debt, not a new one.
export async function handleOneTimeFailed(
  ctx: WebhookContext,
  intent: IntentOf<"one_time_failed">,
): Promise<WebhookOutcome> {
  const { env, event, receivedAt, accountId, connectionId } = ctx;
  if (await findOneTimeByPaymentIntent(env, accountId, intent.paymentIntentId)) {
    return notOurs(ctx, "duplicate_attempt");
  }
  const failure = await readOneTimeFailure(env, connectionId, intent, receivedAt);
  if (failure.skip) return notOurs(ctx, failure.skip);
  if (failure.customerId && (await isDeletedCustomer(env, accountId, failure.customerId))) {
    return notOurs(ctx, "customer_deleted");
  }
  const email = failure.email ?? "";
  const decline = bestDecline(intent.declineCode, failure.decline);
  // Recorded either way, so the merchant sees it. No sequence runs with nobody to write to, with the emails
  // switched off, or for a failure that is already old when Foxhound first hears of it (the 30 days of history
  // read when an account is linked): a customer is not written to about a purchase they gave up weeks ago.
  const failedAt = stripeDate(event.created);
  const stale = receivedAt.getTime() - failedAt.getTime() > ONE_TIME_FRESH_MS;
  const silent = email === "" || stale || !(await oneTimeEmailsEnabled(env, accountId));
  const notEmailed = silent
    ? undefined
    : (refusedReason(failure.blocked, decline.declineCategory) ??
      // Not held until the bill is paid, as an invoice is: a purchase is given up on within days.
      ((await readOverdueInvoice(getDb(env), accountId, failedAt))
        ? EMAIL_SKIPPED_BILL_OVERDUE
        : undefined));
  // Paid another way already, read from Stripe because that payment's event may have come first (and matched
  // nothing) or never come. Throws on a Stripe failure, so the event is redelivered.
  const settled =
    silent || notEmailed
      ? null
      : await findSettlingPayment(
          await requireConnectedStripe(env, connectionId),
          {
            paymentIntentId: intent.paymentIntentId,
            amountCents: intent.amountCents,
            currency: intent.currency,
            customerId: failure.customerId,
            email,
            failedAt,
          },
          receivedAt,
        );
  const start = !silent && !notEmailed && !settled;
  const failedPaymentId = crypto.randomUUID();
  const applied = await commitBatch(ctx, (db) => [
    ...buildIntakeBatch(db, {
      ...intakeIdentity(ctx, failedPaymentId),
      // The id the row is unique on while active: for a one-time payment, its PaymentIntent.
      invoiceId: intent.paymentIntentId,
      customerId: failure.customerId ?? "",
      subscriptionId: null,
      customerEmail: email,
      customerName: failure.name,
      purchase: failure.purchase,
      amountCents: intent.amountCents,
      currency: intent.currency,
      paymentKind: failure.kind,
      paymentLinkId: failure.paymentLinkId,
      ...decline,
      sequence: start ? "start" : "none",
      notEmailed,
    }),
    ...(start
      ? buildOneTimeEmailCaps(db, { accountId, failedPaymentId, email, now: receivedAt })
      : []),
  ]);
  if (applied && settled) await recordSettlement(env, { accountId, failedPaymentId }, settled);
  return writeOutcome(applied);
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
    logEvent("one_time_fee_read_failed", { error: errorMessage(err) }, { level: "error" });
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

// payment_intent.canceled: the merchant (or their integration) gave the payment up, so a live recovery for it stops,
// or one waiting its turn never starts.
// Only for a payment made outside Checkout. A Checkout Session cancels its PaymentIntent when it expires, a day
// after the customer left, and that customer can still be sent back to buy.
export async function handleOneTimeCanceled(
  ctx: WebhookContext,
  intent: IntentOf<"one_time_canceled">,
): Promise<WebhookOutcome> {
  const { env, accountId } = ctx;
  const own = await findOneTimeByPaymentIntent(env, accountId, intent.paymentIntentId);
  const live =
    own?.status === FAILED_PAYMENT_STATUS_ACTIVE || own?.status === FAILED_PAYMENT_STATUS_WAITING;
  if (!own || own.kind !== KIND_PAYMENT || !live) {
    return notOurs(ctx, own ? "nothing_to_stop" : "no_failed_payment");
  }
  return stopRecovery(ctx, [own.id]);
}
