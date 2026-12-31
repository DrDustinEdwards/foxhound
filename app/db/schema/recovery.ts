import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

import { id, ts, bool } from "./columns";
import { stripeConnections, accountRef } from "./tenancy";

export const failedPayments = sqliteTable(
  "failed_payments",
  {
    id: id(),
    stripeEventId: text("stripe_event_id").notNull(),
    stripeInvoiceId: text("stripe_invoice_id").notNull(),
    stripeCustomerId: text("stripe_customer_id").notNull(),
    customerEmail: text("customer_email").notNull(),
    customerName: text("customer_name"),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull(),
    declineCode: text("decline_code"),
    declineCategory: text("decline_category").notNull(),
    planName: text("plan_name"),
    customerSince: ts("customer_since"),
    status: text("status").notNull(),
    detectedAt: ts("detected_at").notNull(),
    resolvedAt: ts("resolved_at"),
    notes: text("notes"),
    cardBrand: text("card_brand"),
    cardCountry: text("card_country"),
    cardFunding: text("card_funding"),
    /** The card network's advice and raw decline code from the declined charge's outcome. The advice can override the decline category (recovery/decline.ts applyNetworkAdvice), and a stored "do_not_try_again" stops every silent retry (engine/retry-step.ts). */
    networkAdviceCode: text("network_advice_code"),
    networkDeclineCode: text("network_decline_code"),
    deletedAt: ts("deleted_at"),
    processor: text("processor"),
    processorPaymentId: text("processor_payment_id"),
    processorCustomerId: text("processor_customer_id"),
    subscriptionStart: ts("subscription_start"),
    /** The invoice's subscription, null when it has none. A subscription that ends stops only its own payments. */
    subscriptionId: text("subscription_id"),
    customerAgeDays: integer("customer_age_days"),
    accountId: accountRef(),
    stripeConnectionId: text("stripe_connection_id").references(() => stripeConnections.id),
    isRenewalNoise: bool("is_renewal_noise").notNull().default(false),
    /** What failed and so how it is collected (lib/recovery/payment-kind.ts). For the one-time kinds
     *  stripe_invoice_id holds the PaymentIntent id, the id the row is unique on while active. */
    kind: text("kind").notNull().default("invoice"),
    /** The Payment Link a "checkout" payment's session came from (Checkout Session payment_link), null for any other payment. */
    stripePaymentLinkId: text("stripe_payment_link_id"),
    /** The order-independent half of refund handling: a refund processed before invoice.payment_succeeded has no recovered_payments row to stamp and would be lost, leaving the fee billable. Written on every refund; buildRecoveryBatch reads it. First refund wins. */
    refundSignalAt: ts("refund_signal_at"),
    /** Cumulative refunded amount from Stripe (charge.amount_refunded): the order-independent half of refunded_cents. refund_signal_at is set only on a FULL refund. */
    refundSignalCents: integer("refund_signal_cents"),
    /** The dispute twin of refund_signal_at: a recovery recorded afterwards is born disputed. First dispute wins. */
    disputeSignalAt: ts("dispute_signal_at"),
  },
  (t) => [
    index("failed_payments_account_idx").on(t.accountId),
    index("failed_payments_invoice_idx").on(t.stripeInvoiceId),
    // At most one ACTIVE failed_payment per invoice per account: the backstop against a concurrent double intake. Per
    // account, so a Stripe account linked again to a new Foxhound account gets its own rows for the same invoices.
    uniqueIndex("failed_payments_account_active_invoice_uq")
      .on(t.accountId, t.stripeInvoiceId)
      .where(sql`${t.status} = 'active'`),
    // The same for one Stripe is still retrying, so two failures of an invoice read at once cannot leave two rows.
    uniqueIndex("failed_payments_account_live_invoice_uq")
      .on(t.accountId, t.stripeInvoiceId)
      .where(sql`${t.status} in ('active', 'stripe_retrying')`),
    // One PaymentIntent pays for one failed one-time payment. Not an invoice's: marked recovered by hand and failed
    // again, it can be recovered twice.
    uniqueIndex("failed_payments_account_paid_by_uq")
      .on(t.accountId, t.processorPaymentId)
      .where(sql`${t.status} = 'recovered' and ${t.kind} in ('checkout', 'payment')`),
  ],
);

/** A Stripe customer the merchant deleted, by id alone. Their personal data is erased here when it happens
 *  (webhooks/customer-deleted.ts), and an event that arrives late must not write it back. */
export const deletedCustomers = sqliteTable(
  "deleted_customers",
  {
    id: id(),
    accountId: accountRef(),
    stripeCustomerId: text("stripe_customer_id").notNull(),
    deletedAt: ts("deleted_at").notNull(),
    /** How far the account's stored Stripe events have been scrubbed of them, by webhook_events rowid; null once all
     *  have (webhooks/deleted-customer-events.ts). */
    eventsScrubCursor: integer("events_scrub_cursor").default(0),
  },
  (t) => [uniqueIndex("deleted_customers_account_customer_uq").on(t.accountId, t.stripeCustomerId)],
);

/** The columns a recovery step and a win-back step share: when it runs and ran,
 *  its result, the AI-written mail and its first open and click. */
const sentStepColumns = () => ({
  scheduledAt: ts("scheduled_at").notNull(),
  executedAt: ts("executed_at"),
  result: text("result"),
  aiSubject: text("ai_subject"),
  aiBodyHtml: text("ai_body_html"),
  openedAt: ts("opened_at"),
  clickedAt: ts("clicked_at"),
});

export const recoverySteps = sqliteTable(
  "recovery_steps",
  {
    id: id(),
    failedPaymentId: text("failed_payment_id")
      .notNull()
      .references(() => failedPayments.id),
    stepType: text("step_type").notNull(),
    stepNumber: integer("step_number"),
    ...sentStepColumns(),
    deletedAt: ts("deleted_at"),
    emailOpenedCount: integer("email_opened_count"),
    emailClickedCount: integer("email_clicked_count"),
    /** Why the FIRST click (clicked_at) is not trusted as human engagement, or null when it is. Text rather than a boolean so the ledger can say WHICH test the click failed. */
    clickSuspectReason: text("click_suspect_reason"),
    /** The latest click that passed every test, up to the payment's recovery: a click after that never replaces the one
     *  the recovery was attributed to. Read clicks through latestCleanClick (lib/recovery/attribution.ts). */
    lastCleanClickAt: ts("last_clean_click_at"),
    /** When the email's hidden link was last fetched. */
    lastTrapAt: ts("last_trap_at"),
    lastOpenedAt: ts("last_opened_at"),
    lastClickedAt: ts("last_clicked_at"),
    timeToOpenMinutes: integer("time_to_open_minutes"),
    emailSendHour: integer("email_send_hour"),
    emailSendDayOfWeek: integer("email_send_day_of_week"),
    retryResult: text("retry_result"),
    abVariant: text("ab_variant"),
    customBody: text("custom_body"),
    /** The payment method a retry_new_card step charges (cron/new-card.ts). Null on every scheduled step, which charges the default. */
    paymentMethodId: text("payment_method_id"),
    accountId: accountRef(),
    attemptCount: integer("attempt_count").notNull().default(0),
    lastAttemptError: text("last_attempt_error"),
    nextRetryAt: ts("next_retry_at"),
    /** Set when this payment was listed in ANOTHER payment's email (cron/due-together.ts): that email's step. An open or
     *  click of the email is stamped on both, because it asked for both payments. */
    sentWithStepId: text("sent_with_step_id"),
  },
  (t) => [
    index("recovery_steps_sent_with_idx")
      .on(t.sentWithStepId)
      .where(sql`${t.sentWithStepId} is not null`),
    index("recovery_steps_account_idx").on(t.accountId),
    index("recovery_steps_failed_payment_idx").on(t.failedPaymentId),
  ],
);

export const recoveredPayments = sqliteTable(
  "recovered_payments",
  {
    id: id(),
    failedPaymentId: text("failed_payment_id")
      .notNull()
      .references(() => failedPayments.id),
    recoveredAt: ts("recovered_at").notNull(),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull(),
    recoveryMethod: text("recovery_method").notNull(),
    recoveredByStepId: text("recovered_by_step_id").references(() => recoverySteps.id),
    deletedAt: ts("deleted_at"),
    daysToRecover: integer("days_to_recover"),
    accountId: accountRef(),
    /** Set when the charge is FULLY refunded: no fee is owed at all. */
    refundedAt: ts("refunded_at"),
    /** How much of this recovery the merchant has refunded, cumulative. The fee is 20% of amount_cents minus this: a full refund means no fee. */
    refundedCents: integer("refunded_cents").notNull().default(0),
    attributionKind: text("attribution_kind").notNull().default("stripe_baseline"),
    attributionRef: text("attribution_ref"),
    attributedAt: ts("attributed_at"),
    disputedAt: ts("disputed_at"),
    // What Stripe actually took, from the paying charge's balance transaction,
    // read best effort when the recovery is recorded. Null when the read failed
    // or has not happened. Display only: billing stays on amount_cents (gross).
    // net_currency is the balance transaction's (settlement) currency, which
    // can differ from `currency`.
    stripeBalanceTransactionId: text("stripe_balance_transaction_id"),
    stripeFeeCents: integer("stripe_fee_cents"),
    netAmountCents: integer("net_amount_cents"),
    netCurrency: text("net_currency"),
  },
  (t) => [
    index("recovered_payments_account_idx").on(t.accountId),
    index("recovered_payments_failed_payment_idx").on(t.failedPaymentId),
    check(
      "recovered_payments_attribution_kind_ck",
      sql`${t.attributionKind} in ('foxhound_retry', 'email_engaged', 'card_update', 'stripe_baseline', 'manual')`,
    ),
  ],
);

export type ExpiringCardAlertReason = "card_expiring" | "no_payment_method";

export const expiringCardAlerts = sqliteTable(
  "expiring_card_alerts",
  {
    id: id(),
    stripeCustomerId: text("stripe_customer_id").notNull(),
    customerEmail: text("customer_email").notNull(),
    customerName: text("customer_name"),
    cardLast4: text("card_last4"),
    cardBrand: text("card_brand"),
    expiresMonth: integer("expires_month").notNull(),
    expiresYear: integer("expires_year").notNull(),
    alertSentAt: ts("alert_sent_at"),
    createdAt: ts("created_at").notNull(),
    accountId: accountRef(),
    stripeConnectionId: text("stripe_connection_id").references(() => stripeConnections.id),
    deletedAt: ts("deleted_at"),
    // 'card_expiring' is every row the nightly scan and customer.updated write. 'no_payment_method' is a trialing customer with nothing to charge at conversion, recorded off customer.subscription.trial_will_end; its card columns are NULL and expires_month/expires_year carry the TRIAL END month, so the unique tuple below dedupes it per trial-end month as it dedupes a card per expiry month.
    reason: text("reason").$type<ExpiringCardAlertReason>().notNull().default("card_expiring"),
  },
  (t) => [
    // ONE CANDIDATE PER CARD EXPIRY MONTH, so the nightly scan and the customer.updated webhook cannot warn a customer twice. PLAIN, not partial on deleted_at, so a soft-deleted alert still blocks the same card and month.
    uniqueIndex("expiring_card_alerts_card_month_uq").on(
      t.accountId,
      t.stripeCustomerId,
      t.expiresMonth,
      t.expiresYear,
    ),
  ],
);

export const winBackSequences = sqliteTable(
  "win_back_sequences",
  {
    id: id(),
    stripeCustomerId: text("stripe_customer_id").notNull(),
    stripeSubscriptionId: text("stripe_subscription_id").notNull(),
    customerEmail: text("customer_email").notNull(),
    customerName: text("customer_name"),
    planName: text("plan_name"),
    amountCents: integer("amount_cents"),
    currency: text("currency"),
    cancelReason: text("cancel_reason"),
    status: text("status").notNull(),
    createdAt: ts("created_at").notNull(),
    resolvedAt: ts("resolved_at"),
    reactivatedAt: ts("reactivated_at"),
    reactivatedByStepId: text("reactivated_by_step_id"),
    accountId: accountRef(),
    stripeConnectionId: text("stripe_connection_id").references(() => stripeConnections.id),
  },
  (t) => [
    index("win_back_sequences_account_idx").on(t.accountId),
    uniqueIndex("win_back_sequences_account_subscription_uq").on(
      t.accountId,
      t.stripeSubscriptionId,
    ),
  ],
);

export const winBackSteps = sqliteTable(
  "win_back_steps",
  {
    id: id(),
    winBackSequenceId: text("win_back_sequence_id")
      .notNull()
      .references(() => winBackSequences.id),
    stepNumber: integer("step_number").notNull(),
    ...sentStepColumns(),
    accountId: accountRef(),
    deletedAt: ts("deleted_at"),
    attemptCount: integer("attempt_count").notNull().default(0),
    lastAttemptError: text("last_attempt_error"),
    nextRetryAt: ts("next_retry_at"),
  },
  (t) => [
    index("win_back_steps_sequence_idx").on(t.winBackSequenceId),
    index("win_back_steps_account_idx").on(t.accountId),
  ],
);
