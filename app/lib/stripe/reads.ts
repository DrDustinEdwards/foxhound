import { errorMessage } from "@dustinedwards/site-runtime/log";
import type Stripe from "stripe";

import type {
  AuditDispute,
  AuditEvent,
  AuditInvoice,
  AuditOneTimePayment,
  AuditSubscription,
  ReadOutcome,
} from "~/lib/audit/types";

// The Stripe half the pure engine takes as injected input.
// EVERY ROW IS NARROWED AS IT IS READ: each page is cut down to the fields the engine reads before the next page arrives, and the full object is never kept.

/**
 * Walk an auto-paginating Stripe list to the end, keeping only what `narrow` returns for each row.
 * THE ONE IMPLEMENTATION.
 */
export async function collectPaginated<T, R>(
  list: AsyncIterable<T>,
  narrow: (item: T) => R,
): Promise<R[]> {
  const rows: R[] = [];
  for await (const item of list) rows.push(narrow(item));
  return rows;
}

/**
 * The most rows one audit list keeps. Every audit list stops here: a merchant with more rows than this
 * gets a result that says the read was cut short (`truncated`), never one that claims every row was seen.
 * 2,000 rows is 20 pages a list, which keeps one audit well inside a Worker's subrequest and memory budget.
 */
export const AUDIT_READ_ROW_CAP = 2_000;

/**
 * Like collectPaginated, but stops at `cap` rows. `truncated` is true only when the list had a row past
 * the cap, so a list of exactly `cap` rows is complete.
 */
async function collectCapped<T, R>(
  list: AsyncIterable<T>,
  narrow: (item: T) => R,
  cap: number = AUDIT_READ_ROW_CAP,
): Promise<{ rows: R[]; truncated: boolean }> {
  const rows: R[] = [];
  for await (const item of list) {
    if (rows.length >= cap) return { rows, truncated: true };
    rows.push(narrow(item));
  }
  return { rows, truncated: false };
}

/** The reason string a caller sees when a read throws. Never the raw error
 *  object, which can carry request context, and never a wide dash. */
function reasonFor(what: string, err: unknown): string {
  const detail = errorMessage(err);
  return `Could not read ${what} from Stripe: ${detail}`;
}

/** One audit read, walked to the row cap, narrowed row by row, its count logged. */
async function read<T, R>(
  what: string,
  list: () => AsyncIterable<T>,
  narrow: (item: T) => R,
): Promise<ReadOutcome<R>> {
  try {
    const { rows, truncated } = await collectCapped(list(), narrow);
    console.info(
      `audit stripe read ${what}: ${rows.length} rows${truncated ? " (truncated)" : ""}`,
    );
    return truncated
      ? { ok: true, data: rows, truncated: true, what }
      : { ok: true, data: rows };
  } catch (err) {
    return { ok: false, reason: reasonFor(what, err) };
  }
}

type InvoiceWithCharge = Stripe.Invoice & {
  charge?: string | Stripe.Charge | null;
  last_payment_error?: { code?: string | null } | null;
};

/** An invoice as the engine reads it: amount, currency, dates and the three
 *  places a decline code can sit (engine.ts extractDeclineCode). */
function narrowInvoice(invoice: Stripe.Invoice): AuditInvoice {
  const full = invoice as InvoiceWithCharge;
  const charge =
    typeof full.charge === "object" && full.charge
      ? { failure_code: full.charge.failure_code }
      : null;
  return {
    id: full.id,
    amount_due: full.amount_due,
    currency: full.currency,
    due_date: full.due_date,
    created: full.created,
    last_finalization_error: full.last_finalization_error
      ? { decline_code: full.last_finalization_error.decline_code }
      : null,
    last_payment_error: full.last_payment_error
      ? { code: full.last_payment_error.code }
      : null,
    charge,
  };
}

/** A subscription as the engine reads it: status, currency, customer id, the
 *  card's expiry, the first item's price, and the cancellation. */
function narrowSubscription(
  subscription: Stripe.Subscription,
): AuditSubscription {
  // The subscription's own card, else the customer's default (what Stripe
  // charges when the subscription names none).
  const customer =
    typeof subscription.customer === "object" &&
    !("deleted" in subscription.customer)
      ? subscription.customer
      : null;
  const pm =
    subscription.default_payment_method ??
    customer?.invoice_settings?.default_payment_method ??
    null;
  const card = pm && typeof pm === "object" ? pm.card : null;
  const price = subscription.items?.data?.[0]?.price;
  return {
    status: subscription.status,
    currency: subscription.currency,
    customer:
      typeof subscription.customer === "string"
        ? subscription.customer
        : subscription.customer?.id,
    default_payment_method: card
      ? { card: { exp_month: card.exp_month, exp_year: card.exp_year } }
      : null,
    items: {
      data: price
        ? [
            {
              price: {
                unit_amount: price.unit_amount,
                recurring: price.recurring
                  ? {
                      interval: price.recurring.interval,
                      interval_count: price.recurring.interval_count,
                    }
                  : null,
              },
            },
          ]
        : [],
    },
    canceled_at: subscription.canceled_at,
    cancellation_details: subscription.cancellation_details
      ? { reason: subscription.cancellation_details.reason }
      : null,
  };
}

/** A dispute as the engine reads it. */
function narrowDispute(dispute: Stripe.Dispute): AuditDispute {
  return {
    status: dispute.status,
    amount: dispute.amount,
    currency: dispute.currency,
    evidence_details: dispute.evidence_details
      ? { submission_count: dispute.evidence_details.submission_count }
      : null,
  };
}

/** The engine counts Card Updater events and reads nothing inside one. */
function narrowEvent(): AuditEvent {
  return {};
}

/** Uncollectible invoices created inside the lookback. */
export function readUncollectibleInvoices(
  stripe: Stripe,
  lookbackStartSeconds: number,
): Promise<ReadOutcome<AuditInvoice>> {
  return read(
    "failed invoices",
    () =>
      stripe.invoices.list({
        status: "uncollectible",
        created: { gte: lookbackStartSeconds },
        limit: 100,
      }),
    narrowInvoice,
  );
}

/** Whether the PaymentIntent pays an invoice. The invoice reads and events own those. */
export async function paysAnInvoice(
  stripe: Stripe,
  paymentIntentId: string,
): Promise<boolean> {
  const payments = await stripe.invoicePayments.list({
    payment: { type: "payment_intent", payment_intent: paymentIntentId },
    limit: 1,
  });
  return payments.data.length > 0;
}

/**
 * The most failed PaymentIntents one audit asks Stripe about: on the pinned API version a PaymentIntent names no
 * invoice, so each one costs a call to learn whether it pays one. Past the cap the read says it was cut short.
 */
export const INVOICE_LINK_LOOKUP_CAP = 100;

/** How many of those lookups run at once. */
const INVOICE_LINK_LOOKUP_GROUP = 10;

const ONE_TIME_PAYMENTS = "failed one-time payments";

/** A PaymentIntent as listed: the engine's row, and the status this module filters on. */
function narrowPaymentIntent(paymentIntent: Stripe.PaymentIntent): {
  status: Stripe.PaymentIntent.Status;
  payment: AuditOneTimePayment;
} {
  const error = paymentIntent.last_payment_error;
  return {
    status: paymentIntent.status,
    payment: {
      id: paymentIntent.id,
      amount: paymentIntent.amount,
      currency: paymentIntent.currency,
      created: paymentIntent.created,
      last_payment_error: error
        ? { code: error.code, decline_code: error.decline_code }
        : null,
    },
  };
}

/**
 * Failed one-time payments created inside the lookback: PaymentIntents that failed and are still unpaid (status
 * requires_payment_method with a last_payment_error, as the webhook reads one) and pay no invoice. A paid, canceled
 * or never-attempted PaymentIntent is not a failure, and an invoice's PaymentIntent is the invoice reads' to count.
 * THE READ FAILS WHOLE when an invoice lookup fails: a payment whose invoice is unknown is neither counted here,
 * which could count one debt twice, nor dropped as if it were not there.
 */
export async function readFailedOneTimePayments(
  stripe: Stripe,
  lookbackStartSeconds: number,
): Promise<ReadOutcome<AuditOneTimePayment>> {
  const listed = await read(
    ONE_TIME_PAYMENTS,
    () =>
      stripe.paymentIntents.list({
        created: { gte: lookbackStartSeconds },
        limit: 100,
      }),
    narrowPaymentIntent,
  );
  if (!listed.ok) return listed;
  const failed = listed.data
    .filter(
      (row) =>
        row.status === "requires_payment_method" &&
        row.payment.last_payment_error !== null,
    )
    .map((row) => row.payment);
  const checked = failed.slice(0, INVOICE_LINK_LOOKUP_CAP);
  try {
    // IN SMALL GROUPS: Stripe allows 25 read requests a second in test mode, and the audit's other reads run beside this.
    const invoiced: boolean[] = [];
    for (
      let start = 0;
      start < checked.length;
      start += INVOICE_LINK_LOOKUP_GROUP
    ) {
      const group = checked.slice(start, start + INVOICE_LINK_LOOKUP_GROUP);
      invoiced.push(
        ...(await Promise.all(
          group.map(async (payment) =>
            payment.id ? paysAnInvoice(stripe, payment.id) : false,
          ),
        )),
      );
    }
    const data = checked.filter((_, index) => !invoiced[index]);
    const truncated =
      listed.truncated === true || failed.length > checked.length;
    return truncated
      ? { ok: true, data, truncated: true, what: ONE_TIME_PAYMENTS }
      : { ok: true, data };
  } catch (err) {
    return { ok: false, reason: reasonFor(ONE_TIME_PAYMENTS, err) };
  }
}

/** Open invoices. The overdue filter is the ENGINE's, not this module's: a read
 *  returns what Stripe has and the pure half decides what counts. */
export function readOpenInvoices(
  stripe: Stripe,
): Promise<ReadOutcome<AuditInvoice>> {
  return read(
    "open invoices",
    () => stripe.invoices.list({ status: "open", limit: 100 }),
    narrowInvoice,
  );
}

/**
 * Every subscription in any state, with the default payment method expanded. The cron narrows to
 * `status: "active"` because it only alerts on live subscriptions; the audit needs `"all"` because
 * past-due and canceled subscriptions are in its past-due and business health scopes.
 */
export function readSubscriptions(
  stripe: Stripe,
): Promise<ReadOutcome<AuditSubscription>> {
  return read(
    "subscriptions",
    () =>
      stripe.subscriptions.list({
        status: "all",
        limit: 100,
        expand: [
          "data.default_payment_method",
          "data.customer.invoice_settings.default_payment_method",
        ],
      }),
    narrowSubscription,
  );
}

export function readDisputes(
  stripe: Stripe,
): Promise<ReadOutcome<AuditDispute>> {
  return read(
    "disputes",
    () => stripe.disputes.list({ limit: 100 }),
    narrowDispute,
  );
}

/** Card Updater events in the CAU window. */
export function readCardUpdaterEvents(
  stripe: Stripe,
  windowStartSeconds: number,
): Promise<ReadOutcome<AuditEvent>> {
  return read(
    "card updater events",
    () =>
      stripe.events.list({
        type: "payment_method.automatically_updated",
        created: { gte: windowStartSeconds },
        limit: 100,
      }),
    narrowEvent,
  );
}
