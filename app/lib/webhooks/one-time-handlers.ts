// One-time payments (no invoice behind them) failing, going through, or being canceled.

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
  EMAIL_SKIPPED_STORE_SUBSCRIPTION,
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
  findPayerOneTimes,
  findSameAmountOneTimes,
  hasOpenOneTime,
  pickSamePurchase,
} from "./one-time-lookups";
import { buildOneTimeEmailCaps } from "./one-time-caps";
import {
  findSettlingPayment,
  readFailedOrders,
  readOneTimeFailure,
  readOneTimePayment,
} from "./one-time-reads";
import { bestDecline, intakeIdentity, stopRecovery } from "./recovery-handlers";
import { recordRecovery, recordSettlement } from "./recovery-write";
import { isAnotherTry, isSameOrder } from "./store-order";

/** How old a failure can be when first seen and still be emailed about. */
const ONE_TIME_FRESH_MS = ONE_TIME_MAX_AGE_DAYS * DAY_MS;

const ONGOING_STATUSES: ReadonlySet<string> = new Set([
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_WAITING,
]);

/** Claimed WITHOUT its payload: these events arrive for every payment on the merchant's account, and a stranger's
 *  payment details are not kept. */
const notOurs = (ctx: WebhookContext, reason: string) =>
  claimOnly(ctx, reason, { keepPayload: false });

async function oneTimeEmailsEnabled(env: Env, accountId: string): Promise<boolean> {
  const [row] = await getDb(env)
    .select({ enabled: accounts.oneTimeEmailsEnabled })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  return row?.enabled ?? true;
}

/** A blocked attempt or a fraud decline is no customer who meant to pay, and the address may not be the payer's. */
function refusedReason(blocked: boolean, declineCategory: string): string | undefined {
  if (blocked) return EMAIL_SKIPPED_BLOCKED;
  return declineCategory === "fraud" ? EMAIL_SKIPPED_FRAUD_DECLINE : undefined;
}

// ONE ROW PER PAYMENTINTENT, EVER: a second card on the same payment fails the same PaymentIntent, the same debt.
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
  // A store's retry of an order already being written about is that same debt: one row, one set of emails.
  if (failure.order) {
    const { order } = failure;
    const open = await findPayerOneTimes(
      env,
      { accountId, connectionId },
      { customerId: failure.customerId, email: failure.email },
      receivedAt,
    );
    const orders = await readFailedOrders(
      env,
      connectionId,
      open.filter((row) => ONGOING_STATUSES.has(row.status)),
    );
    const sameOrder = orders.some((row) => isSameOrder(row.order, order));
    if (sameOrder) return notOurs(ctx, "duplicate_attempt");
  }
  const email = failure.email ?? "";
  const decline = bestDecline(intent.declineCode, failure.decline);
  // Recorded either way, so the merchant sees it. A failure already old when first heard of (the history read at link
  // time) is not emailed about.
  const failedAt = stripeDate(event.created);
  const stale = receivedAt.getTime() - failedAt.getTime() > ONE_TIME_FRESH_MS;
  const silent = email === "" || stale || !(await oneTimeEmailsEnabled(env, accountId));
  const notEmailed = silent
    ? undefined
    : (refusedReason(failure.blocked, decline.declineCategory) ??
      (failure.storeSubscription ? EMAIL_SKIPPED_STORE_SUBSCRIPTION : undefined) ??
      // Not held until the bill is paid, as an invoice is: a purchase is given up on within days.
      ((await readOverdueInvoice(getDb(env), accountId, failedAt))
        ? EMAIL_SKIPPED_BILL_OVERDUE
        : undefined));
  // Paid another way already? Read from Stripe, because that payment's event may have come first or never come.
  // Throws on a Stripe failure, so the event is redelivered.
  const found =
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
            order: failure.order,
          },
          receivedAt,
        );
  // Pending or refunded elsewhere on the order: the check before each email decides.
  const settled = typeof found === "string" ? null : found;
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

/** Best effort: the recovery never waits on it. */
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

// payment_intent.succeeded arrives for EVERY payment. It recovers a failure when it is the PaymentIntent that failed,
// or the same customer paying for the same store order, or the same amount, another way, which stops Foxhound asking
// for money already paid. A shopper who starts over on the same store with another total ends the reminders, unrecovered.
// Whether a fee is owed is attribution's question.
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
  const candidates = await findSameAmountOneTimes(
    env,
    { accountId, connectionId },
    {
      amountCents: intent.amountCents,
      currency: intent.currency,
      paidAt: recoveredAt,
    },
  );
  // Throws on a Stripe failure: claiming it unread could leave a paid customer in an email sequence.
  const readPayment = () => readOneTimePayment(env, connectionId, intent.paymentIntentId);
  // A store names no email on the payment itself unless it has Stripe send receipts, and a guest's next order is a new
  // Stripe customer. Read only while this Stripe account has a failure open, so the cost guard holds.
  const early =
    intent.order &&
    !intent.customerEmail &&
    (await hasOpenOneTime(env, { accountId, connectionId }))
      ? await readPayment()
      : null;
  const ofPayer = intent.order
    ? await findPayerOneTimes(
        env,
        { accountId, connectionId },
        { customerId: intent.customerId, email: intent.customerEmail ?? early?.email ?? null },
        recoveredAt,
      )
    : [];
  if (candidates.length === 0 && ofPayer.length === 0) return notOurs(ctx, "no_failed_payment");
  const payment = early ?? (await readPayment());
  if (payment.paysInvoice) return notOurs(ctx, "invoice_payment");
  const { order } = intent;
  const orders = order ? await readFailedOrders(env, connectionId, ofPayer) : [];
  const failedPaymentId =
    orders.find((row) => order && isSameOrder(row.order, order))?.id ??
    // A failure known to be for another order is not this purchase, whatever its amount.
    pickSamePurchase(
      candidates.filter((c) => !orders.some((row) => row.id === c.id)),
      { customerId: intent.customerId, email: intent.customerEmail ?? payment.email },
    );
  if (!failedPaymentId) {
    // Bought another way, for another total: nothing was recovered, but a reminder could have them buy it twice.
    const startedOver = orders.filter(
      (row) => order && ONGOING_STATUSES.has(row.status) && isAnotherTry(row.order, order),
    );
    return startedOver.length > 0
      ? stopRecovery(
          ctx,
          startedOver.map((row) => row.id),
        )
      : notOurs(ctx, "no_failed_payment");
  }
  return recordRecovery(ctx, {
    ...paid,
    failedPaymentId,
    chargeFee: payment.chargeFee,
    paidByPaymentIntentId: intent.paymentIntentId,
  });
}

// The merchant gave the payment up, so a live or waiting recovery stops. Only outside Checkout: a session cancels its
// PaymentIntent when it expires, and that customer can still be sent back to buy.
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
