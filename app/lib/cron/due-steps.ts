// The recovery tick's reads: processable accounts, due steps, the per-payment step choice, exhausted sequences.

import { type ConnectionCredential, canReachConnection } from "~/lib/stripe/connection-client";
import {
  connectionCredentialColumns,
  primaryConnectionValue,
  senderNameOrAccountName,
  verifiedSender,
} from "~/lib/stripe/connections.server";
import {
  and,
  asc,
  eq,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  not,
  notExists,
  notLike,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { inList } from "@dustinedwards/site-runtime/d1";
import { type Db, accounts, failedPayments, getDb, recoverySteps, stripeConnections } from "~/db";
import {
  type DeclineCategory,
  DEMO_ACCOUNT_ID_PREFIX,
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_UNRECOVERED,
  HOUR_MS,
  RECOVERY_TICK_LIMIT,
  STEP_TIMING_RETRY_EARLY_HOURS,
} from "~/lib/constants";
import { beganWhileOverdue } from "~/lib/billing/overdue";
import type { EmailStepContext } from "~/lib/engine/execute-step";
import { accountCurrencyOf } from "~/lib/money/totals";
import type { RetryStepContext } from "~/lib/engine/retry-step";
import { HAND_PAID_COPY, ONE_TIME_COPY } from "~/lib/recovery/email-template";
import {
  isOneTimePayment,
  KIND_HAND_PAID_INVOICE,
  KIND_INVOICE,
} from "~/lib/recovery/payment-kind";
import { unpaidSince } from "~/lib/recovery/schedule";
import { readVoiceSamples } from "~/lib/recovery/voice-samples";

// The recovery tick's sweep of due recovery_steps, run through runScheduledJobs (run.ts), which owns overlap, enabled and min-interval gating.
//   - Exactly-once: executors are idempotent (Stripe idempotency key, conditional executed_at claim); a recovery is recorded only by recovery-write.ts.
//   - Isolation: each step has its own try/catch.
//   - Stop: only steps whose parent failed_payment is 'active' are selected (a new card's charge also when the sequence has run out), at most one per payment per tick (silent-first ordering is in the schedule).
//   - Termination: a step must reach a terminal result or be rescheduled, or it is re-selected forever (see recordMissingTokenAttempt). Finished sequences flip to failed_unrecovered (flipExhaustedSequences), its only writer.
//   - Gating: demo, processing-paused and canceled accounts are excluded in the query. billing_exempt is NOT a processing gate (only the fee is waived; see app/db/billable.ts), and cancelledAt is deliberately not a billing gate.

/** Account PROCESSING gate: never a demo, processing-paused or canceled account. Distinct from the billing gate (app/db/billable.ts). */
export function accountProcessingEligibleCondition(): SQL {
  return and(
    eq(accounts.processingPaused, false),
    isNull(accounts.cancelledAt),
    notLike(accounts.id, `${DEMO_ACCOUNT_ID_PREFIX}%`),
  ) as SQL;
}

/** Due now: unexecuted, no result, not soft-deleted, effective time (next_retry_at, else scheduled_at) arrived. */
export function stepDueCondition(now: Date): SQL {
  return and(
    isNull(recoverySteps.executedAt),
    isNull(recoverySteps.result),
    isNull(recoverySteps.deletedAt),
    or(
      lte(recoverySteps.nextRetryAt, now),
      and(isNull(recoverySteps.nextRetryAt), lte(recoverySteps.scheduledAt, now)),
    ),
  ) as SQL;
}

/** Not run yet: stepDueCondition minus timing, so a step waiting on a backoff is still pending. */
export function stepPendingCondition(): SQL {
  return and(
    isNull(recoverySteps.executedAt),
    isNull(recoverySteps.result),
    isNull(recoverySteps.deletedAt),
  ) as SQL;
}

/** Recovery has never been on for this account, so its steps wait, untouched, until it first is
 *  (settings/start-recovery.server.ts). Turned off after that, due steps end instead (recoveryOff). A test connection
 *  never waits, as recoveryOff never applies to it. */
export function neverStartedCondition(): SQL {
  return sql`(exists (
    select 1 from ${accounts} as never_on where never_on.id = ${failedPayments.accountId}
    and never_on.live_sends_enabled = 0 and never_on.recovery_started_at is null
  ) and not exists (
    select 1 from ${stripeConnections} as test_connection
    where test_connection.id = ${failedPayments.stripeConnectionId} and test_connection.livemode = 0
  ))`;
}

/** The payment failed while the merchant's Foxhound bill was overdue and still is: its sequence waits for the bill. */
function heldForBillCondition(): SQL {
  return and(
    beganWhileOverdue(failedPayments.accountId, failedPayments.detectedAt),
    isNull(recoverySteps.paymentMethodId),
  ) as SQL;
}

/**
 * Keep the steps held for an unpaid bill from falling due: a held sequence whose first step is late moves to start now,
 * its days between steps unchanged. So once the bill is paid the sequence runs from its start, not all at once.
 */
export async function postponeHeldSequences(env: Env, now: Date): Promise<void> {
  await buildSequenceRestart(getDb(env), heldForBillCondition(), now);
}

/** A saved card still to be charged goes first. If it is declined the plan follows as it would any decline. */
export const AFTER_SAVED_CARD_MS = STEP_TIMING_RETRY_EARLY_HOURS * HOUR_MS;

/** Moves each active sequence that matches and whose first planned step is late so that step falls due now, its days
 *  between steps unchanged. */
export function buildSequenceRestart(db: Db, matches: SQL, now: Date) {
  const { paymentMethodId: card, scheduledAt } = recoverySteps;
  // Read whole before any row is written, so every step of a sequence moves by the same amount.
  const held = db
    .select({
      failedPaymentId: recoverySteps.failedPaymentId,
      firstAt: sql<number>`min(case when ${card} is null then ${scheduledAt} end)`.as("first_at"),
      startMs: sql`${now.getTime()} + ${AFTER_SAVED_CARD_MS} * max(${card} is not null)`.as(
        "start",
      ),
    })
    .from(recoverySteps)
    .innerJoin(failedPayments, eq(failedPayments.id, recoverySteps.failedPaymentId))
    .where(
      and(eq(failedPayments.status, FAILED_PAYMENT_STATUS_ACTIVE), stepPendingCondition(), matches),
    )
    .groupBy(recoverySteps.failedPaymentId)
    .as("held");
  return db
    .update(recoverySteps)
    .set({ scheduledAt: sql`${scheduledAt} + ${held.startMs} - ${held.firstAt}` })
    .from(held)
    .where(
      and(
        eq(recoverySteps.failedPaymentId, held.failedPaymentId),
        stepPendingCondition(),
        isNull(card),
        lt(held.firstAt, now.getTime()),
      ),
    );
}

/** The payment's own gate on running a step: it is active and not held for an unpaid bill, or its sequence ran out and the step charges a card the customer saved since. */
function paymentRunnableCondition(): SQL {
  return or(
    and(eq(failedPayments.status, FAILED_PAYMENT_STATUS_ACTIVE), not(heldForBillCondition())),
    and(
      eq(failedPayments.status, FAILED_PAYMENT_STATUS_UNRECOVERED),
      isNotNull(recoverySteps.paymentMethodId),
    ),
  ) as SQL;
}

/** failed_payments still 'active' on a processing-eligible account with no step left. */
export async function queryExhaustedSequences(env: Env, limit: number): Promise<string[]> {
  const db = getDb(env);
  const rows = await db
    .select({ id: failedPayments.id })
    .from(failedPayments)
    .innerJoin(accounts, eq(accounts.id, failedPayments.accountId))
    .where(
      and(
        eq(failedPayments.status, FAILED_PAYMENT_STATUS_ACTIVE),
        isNull(failedPayments.deletedAt),
        accountProcessingEligibleCondition(),
        notExists(
          db
            .select({ one: recoverySteps.id })
            .from(recoverySteps)
            .where(
              and(eq(recoverySteps.failedPaymentId, failedPayments.id), stepPendingCondition()),
            ),
        ),
      ),
    )
    .limit(limit);

  // None pending; "has any step" is applied here rather than as a second EXISTS.
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return [];
  const withSteps = await db
    .selectDistinct({ id: recoverySteps.failedPaymentId })
    .from(recoverySteps)
    .where(and(inList(recoverySteps.failedPaymentId, ids), isNull(recoverySteps.deletedAt)));
  return withSteps.map((r) => r.id);
}

/** The terminal flip, conditional on status='active' so it lands once. Operational: a plain batch, no money. */
export function buildExhaustedSequenceFlip(db: Db, failedPaymentIds: string[], now: Date) {
  return db
    .update(failedPayments)
    .set({ status: FAILED_PAYMENT_STATUS_UNRECOVERED, resolvedAt: now })
    .where(
      and(
        inList(failedPayments.id, failedPaymentIds),
        eq(failedPayments.status, FAILED_PAYMENT_STATUS_ACTIVE),
      ),
    );
}

/** One due step joined to the context the executors need. */
export interface DueStepRow {
  stepId: string;
  stepType: string;
  stepNumber: number | null;
  accountId: string;
  failedPaymentId: string;
  scheduledAt: Date;
  nextRetryAt: Date | null;
  attemptCount: number;
  customBody: string | null;
  aiSubject: string | null;
  aiBodyHtml: string | null;
  invoiceId: string;
  amountCents: number;
  currency: string;
  customerEmail: string;
  /** failed_payments.customer_name, for the day 1, 3 and 7 greeting. */
  customerName: string | null;
  /** failed_payments.plan_name: what the payment was for. */
  purchase?: string | null;
  declineCategory: string;
  /** failed_payments.kind. */
  kind: string;
  liveSendsEnabled: boolean;
  /** accounts.one_time_emails_enabled: off skips a one-time payment's emails still to come. */
  oneTimeEmailsEnabled: boolean;
  /** failed_payments.detected_at. */
  detectedAt: Date;
  /** The payment's connection, null when it has none. */
  connection: ConnectionCredential | null;
  merchantName: string | null;
  brandVoice: string | null;
  merchantIndustry: string | null;
  primaryCustomerType: string | null;
  merchantMrrCents: number | null;
  /** accounts.currency, which merchantMrrCents is in. */
  merchantCurrency: string | null;
  brandVoiceSoft: string | null;
  brandVoiceExpired: string | null;
  brandVoiceNetwork: string | null;
  brandVoiceFraud: string | null;
  /** The account's primary connection's `brand_voice_samples`, as stored. */
  brandVoiceSamples?: string | null;
  /** The payment's connection's `reply_to_email`, for the Reply-To. */
  replyToEmail?: string | null;
  sendFrom?: string | null;
  /** The payment's connection's `update_page_url`. */
  updatePageUrl?: string | null;
  /** failed_payments.stripe_customer_id, for the lost-dispute retry check. */
  stripeCustomerId?: string | null;
  /** failed_payments.stripe_connection_id. */
  stripeConnectionId?: string | null;
  /** The connection's stored charges_enabled (account.updated). False holds a retry step; NULL (never told) does not. */
  chargesEnabled?: boolean | null;
  /** failed_payments.network_advice_code, for the do-not-try-again stop. */
  networkAdviceCode?: string | null;
  /** The card a retry_new_card step charges. */
  paymentMethodId?: string | null;
  /** How many of the payment's retries Foxhound has already charged. */
  chargesMade?: number;
}

// Sample emails are saved on the account's primary connection (/settings/brand-voice), read from there whichever connection the payment used.
const primarySamples = primaryConnectionValue<string>(
  stripeConnections.brandVoiceSamples,
  recoverySteps.accountId,
);

/** The payment's retry steps that reached Stripe's charge: every retry result but the ones that made none. */
const chargesMade = sql<number>`(
  select count(*) from recovery_steps as made
  where made.failed_payment_id = ${failedPayments.id}
    and made.result in ('retry_succeeded', 'retry_card_declined', 'retry_failed', 'retry_error')
)`;

/** One recovery step joined to its payment, account and connection. */
function selectStepRows(db: Db) {
  return db
    .select({
      stepId: recoverySteps.id,
      stepType: recoverySteps.stepType,
      stepNumber: recoverySteps.stepNumber,
      accountId: recoverySteps.accountId,
      failedPaymentId: recoverySteps.failedPaymentId,
      scheduledAt: recoverySteps.scheduledAt,
      nextRetryAt: recoverySteps.nextRetryAt,
      attemptCount: recoverySteps.attemptCount,
      customBody: recoverySteps.customBody,
      aiSubject: recoverySteps.aiSubject,
      aiBodyHtml: recoverySteps.aiBodyHtml,
      invoiceId: failedPayments.stripeInvoiceId,
      amountCents: failedPayments.amountCents,
      currency: failedPayments.currency,
      customerEmail: failedPayments.customerEmail,
      customerName: failedPayments.customerName,
      purchase: failedPayments.planName,
      declineCategory: failedPayments.declineCategory,
      kind: failedPayments.kind,
      liveSendsEnabled: accounts.liveSendsEnabled,
      oneTimeEmailsEnabled: accounts.oneTimeEmailsEnabled,
      detectedAt: failedPayments.detectedAt,
      connection: connectionCredentialColumns,
      merchantName: senderNameOrAccountName(stripeConnections.senderName, accounts.name),
      brandVoice: stripeConnections.brandVoice,
      merchantIndustry: accounts.merchantIndustry,
      primaryCustomerType: accounts.primaryCustomerType,
      merchantMrrCents: accounts.merchantMrrSelfReported,
      merchantCurrency: accounts.currency,
      brandVoiceSoft: stripeConnections.brandVoiceSoft,
      brandVoiceExpired: stripeConnections.brandVoiceExpired,
      brandVoiceNetwork: stripeConnections.brandVoiceNetwork,
      brandVoiceFraud: stripeConnections.brandVoiceFraud,
      brandVoiceSamples: primarySamples,
      replyToEmail: stripeConnections.replyToEmail,
      sendFrom: verifiedSender,
      updatePageUrl: stripeConnections.updatePageUrl,
      stripeCustomerId: failedPayments.stripeCustomerId,
      stripeConnectionId: failedPayments.stripeConnectionId,
      chargesEnabled: stripeConnections.chargesEnabled,
      networkAdviceCode: failedPayments.networkAdviceCode,
      paymentMethodId: recoverySteps.paymentMethodId,
      chargesMade,
    })
    .from(recoverySteps)
    .innerJoin(failedPayments, eq(failedPayments.id, recoverySteps.failedPaymentId))
    .innerJoin(accounts, eq(accounts.id, recoverySteps.accountId))
    .leftJoin(stripeConnections, eq(stripeConnections.id, failedPayments.stripeConnectionId));
}

/** Due steps for active failed payments, up to RECOVERY_TICK_LIMIT, earliest first. */
export async function queryDueRecoverySteps(env: Env, now: Date): Promise<DueStepRow[]> {
  return selectStepRows(getDb(env))
    .where(
      and(
        stepDueCondition(now),
        paymentRunnableCondition(),
        not(neverStartedCondition()),
        accountProcessingEligibleCondition(),
      ),
    )
    .orderBy(asc(recoverySteps.scheduledAt))
    .limit(RECOVERY_TICK_LIMIT);
}

/** Effective due time of a row (next_retry_at wins over scheduled_at). */
function dueAtMs(row: DueStepRow): number {
  return (row.nextRetryAt ?? row.scheduledAt).getTime();
}

/** At most one step per failed payment: earliest-due, tiebreak by step number. Pure. */
export function chooseStepsPerPayment(rows: DueStepRow[]): DueStepRow[] {
  const best = new Map<string, DueStepRow>();
  for (const row of rows) {
    const current = best.get(row.failedPaymentId);
    if (
      !current ||
      dueAtMs(row) < dueAtMs(current) ||
      (dueAtMs(row) === dueAtMs(current) && (row.stepNumber ?? 0) < (current.stepNumber ?? 0))
    ) {
      best.set(row.failedPaymentId, row);
    }
  }
  return [...best.values()];
}

/** The joined row queryDueRecoverySteps builds, for ONE step run before its time: one a merchant chose, or a new card's charge. The caller knows it is unexecuted, and may narrow it. */
export async function queryRunnableStep(
  db: Db,
  accountId: string,
  stepId: string,
  when?: SQL,
): Promise<DueStepRow | null> {
  const rows = await selectStepRows(db)
    .where(
      and(
        eq(recoverySteps.id, stepId),
        eq(recoverySteps.accountId, accountId),
        paymentRunnableCondition(),
        accountProcessingEligibleCondition(),
        when,
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export function toRetryContext(row: DueStepRow): RetryStepContext | null {
  if (!canReachConnection(row.connection)) return null; // cannot charge an account it cannot reach
  return {
    stepId: row.stepId,
    failedPaymentId: row.failedPaymentId,
    accountId: row.accountId,
    invoiceId: row.invoiceId,
    amountCents: row.amountCents,
    currency: row.currency,
    connection: row.connection,
    declineCategory: row.declineCategory,
    networkAdviceCode: row.networkAdviceCode ?? null,
    paymentMethodId: row.paymentMethodId ?? null,
    chargesMade: row.chargesMade ?? 0,
    recoveryOff: recoveryOff(row),
  };
}

/** The account's switch is off, so its customers' cards are not charged, as they are not emailed. A test connection is
 *  the exception the other way round from emails: it never mails anyone, and it always retries, because only test cards
 *  can be charged there and a merchant trying Foxhound in a sandbox needs to see a retry work. */
export function recoveryOff(row: Pick<DueStepRow, "liveSendsEnabled" | "connection">): boolean {
  return !row.liveSendsEnabled && row.connection?.livemode !== false;
}

/** The copy's category. An invoice the customer pays by hand is asked to pay it, and a one-time payment to finish it:
 *  neither is ever asked to update a card on file. Everything else is written from its decline category. */
function copyCategory(row: DueStepRow): string {
  if (row.kind === KIND_HAND_PAID_INVOICE) return HAND_PAID_COPY;
  if (isOneTimePayment(row.kind)) return ONE_TIME_COPY;
  return row.declineCategory;
}

/** The kinds of payment one email can ask for together: the ones the customer already owes. */
const DUE_TOGETHER_KINDS: string[] = [KIND_INVOICE, KIND_HAND_PAID_INVOICE];
const REVOKED: DeclineCategory = "revoked";

/** Whether a payment is one that shares its customer's emails (due-together.ts). */
export function dueTogetherCondition(): SQL {
  return and(
    inList(failedPayments.kind, DUE_TOGETHER_KINDS),
    ne(failedPayments.declineCategory, REVOKED),
  ) as SQL;
}

/** What finds the payments due with one: the same customer of the same Stripe account. */
export interface DueTogetherKey {
  stripeConnectionId: string;
  stripeCustomerId: string;
}

/** dueTogetherCondition and the key, read off a row; null for a payment that is emailed about alone. */
function dueTogetherKey(row: DueStepRow): DueTogetherKey | null {
  const { stripeConnectionId, stripeCustomerId } = row;
  if (!DUE_TOGETHER_KINDS.includes(row.kind) || row.declineCategory === REVOKED) return null;
  return stripeConnectionId && stripeCustomerId ? { stripeConnectionId, stripeCustomerId } : null;
}

export function toEmailContext(row: DueStepRow): EmailStepContext {
  return {
    stepId: row.stepId,
    accountId: row.accountId,
    failedPaymentId: row.failedPaymentId,
    stepType: row.stepType,
    attemptCount: row.attemptCount,
    declineCategory: copyCategory(row),
    // A test install (test-mode connection) never mails a customer, whatever the account switch says.
    liveSendsEnabled: row.liveSendsEnabled && row.connection?.livemode !== false,
    unpaidSince: isOneTimePayment(row.kind)
      ? null
      : unpaidSince(row.stepType, row.detectedAt, new Date()),
    oneTimeEmailsOff: isOneTimePayment(row.kind) && row.oneTimeEmailsEnabled === false,
    customerEmail: row.customerEmail,
    customerName: row.customerName,
    amountCents: row.amountCents,
    currency: row.currency,
    purchase: row.purchase ?? null,
    merchantName: row.merchantName ?? "your subscription",
    // Raw for the From header: send.ts applies the default.
    senderName: row.merchantName,
    voiceDescription: row.brandVoice,
    merchantIndustry: row.merchantIndustry,
    primaryCustomerType: row.primaryCustomerType,
    merchantMrrCents: row.merchantMrrCents,
    merchantMrrCurrency: accountCurrencyOf(row.merchantCurrency),
    brandVoiceSoft: row.brandVoiceSoft,
    brandVoiceExpired: row.brandVoiceExpired,
    brandVoiceNetwork: row.brandVoiceNetwork,
    brandVoiceFraud: row.brandVoiceFraud,
    voiceSamples: readVoiceSamples(row.brandVoiceSamples),
    replyTo: row.replyToEmail ?? null,
    sendFrom: row.sendFrom ?? null,
    kind: row.kind,
    dueTogether: dueTogetherKey(row),
    updatePageUrl: row.updatePageUrl ?? null,
    cached: {
      customBody: row.customBody,
      cachedSubject: row.aiSubject,
      cachedBodyHtml: row.aiBodyHtml,
    },
  };
}
