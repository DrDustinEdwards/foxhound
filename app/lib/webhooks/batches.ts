import { and, eq, inArray, sql } from "drizzle-orm";

import type { Db, MoneyWriteBatch } from "~/db";
import {
  failedPayments,
  getDb,
  recoveredPayments,
  webhookEvents,
  winBackSequences,
  winBackSteps,
} from "~/db";
import {
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_STRIPE_RETRYING,
  FAILED_PAYMENT_STATUS_UNRECOVERED,
  RECOVERABLE_FAILED_PAYMENT_STATUSES,
} from "~/lib/constants";
import type { DeclineCategory } from "~/lib/constants";
import { isUniqueConstraintError } from "~/lib/money/serializer";
import { buildRecoveryStepInserts } from "~/lib/engine/intake";
import type { ResolvedAttribution } from "~/lib/recovery/attribution";
import type { PaymentKind } from "~/lib/recovery/payment-kind";
import { buildRecoveryBatch, type RecoveredChargeFee } from "~/lib/recovery/record-recovery";
import { type BillingPeriod, planRecoverySteps } from "~/lib/recovery/schedule";
import { buildStopRecoveryBatch } from "~/lib/recovery/manual-action-batches.server";
import { planWinbackSteps, WINBACK_STATUS } from "~/lib/recovery/winback";

// The atomic batches for connected-account webhooks: each side effect commits with the webhook_events CLAIM through the per-account money-write DO.

export interface WebhookClaimInput {
  stripeEventId: string;
  eventType: string;
  accountId: string | null;
  receivedAt: Date;
  payload: unknown;
}

/** The event as it is stored: without any client_secret, at any depth. A PaymentIntent's or SetupIntent's secret can
 *  still confirm it, and nothing reads a stored event to act on it. */
function withoutClientSecrets(payload: unknown): unknown {
  return JSON.parse(
    JSON.stringify(payload ?? {}, (key, value) => (key === "client_secret" ? undefined : value)),
  );
}

/** The webhook_events claim insert. `processed: true` because it commits atomically with the side effects. */
export function buildWebhookClaim(db: Db, claim: WebhookClaimInput) {
  return db.insert(webhookEvents).values({
    stripeEventId: claim.stripeEventId,
    eventType: claim.eventType,
    receivedAt: claim.receivedAt,
    accountId: claim.accountId,
    processed: true,
    processingStartedAt: claim.receivedAt,
    payload: withoutClientSecrets(claim.payload),
  });
}

/**
 * Claim an event that resolved to nothing we own via a plain insert: the id and type are the claim, the payload is
 * never kept. False when already claimed, by any account or none. Anything else throws, so the route 500s and Stripe
 * retries instead of a 200 that drops the event.
 */
export async function claimEventWithoutPayload(
  env: Env,
  event: { id: string; type: string },
  receivedAt: Date,
): Promise<boolean> {
  const db = getDb(env);
  const [claimed] = await db
    .select({ id: webhookEvents.id })
    .from(webhookEvents)
    .where(eq(webhookEvents.stripeEventId, event.id))
    .limit(1);
  if (claimed) return false;
  try {
    await buildWebhookClaim(db, {
      stripeEventId: event.id,
      eventType: event.type,
      accountId: null,
      receivedAt,
      payload: {},
    });
    return true;
  } catch (err) {
    if (!isUniqueConstraintError(err)) throw err;
    return false;
  }
}

/** The declined charge's network and card facts, stored when intake could read the charge. */
export interface ChargeFacts {
  networkAdviceCode: string | null;
  networkDeclineCode: string | null;
  cardFunding: string | null;
  cardBrand: string | null;
  cardCountry: string | null;
}

export interface IntakeBatchInput {
  claim: WebhookClaimInput;
  failedPaymentId: string;
  accountId: string;
  /** The stripe_connections row this payment belongs to, so the card-update page resolves the right connection for an account with several. */
  stripeConnectionId: string;
  stripeEventId: string;
  invoiceId: string;
  customerId: string;
  /** The invoice's subscription, when it has one. */
  subscriptionId: string | null;
  customerEmail: string;
  customerName: string | null;
  /** What was bought, as the customer's emails name it (recovery/purchase.ts); null when Stripe holds no name. */
  purchase: string | null;
  amountCents: number;
  currency: string;
  declineCode: string | null;
  declineCategory: DeclineCategory;
  /** What failed (failed_payments.kind). Only an invoice Stripe charges itself is planned with retries. */
  paymentKind: PaymentKind;
  /** The invoice's billing period, which the sequence is planned inside. */
  billingPeriod?: BillingPeriod | null;
  /** The Payment Link a checkout payment came from (failed_payments.stripe_payment_link_id). */
  paymentLinkId?: string | null;
  /** When the payment failed, per Stripe (the failure event's created time). Never moved, even when the sequence is planned later: the dashboard measures days-to-recover and failures-per-day from it. */
  detectedAt: Date;
  /** When Foxhound took the failure in: THE SCHEDULE ANCHOR of a sequence that starts now, and the resolved time of one recorded as not emailed. Not detectedAt, so a failure read days late never sends all its emails at once. */
  takenInAt: Date;
  /**
   * "start": Stripe has stopped retrying or the decline is hard (decline.ts isHardDecline). "wait": Stripe is still
   * retrying. "none": a one-time payment nobody can be emailed about, recorded as not recovered with no step; a later
   * payment can still recover it.
   */
  sequence: "start" | "wait" | "none";
  /** With "none": why a payment that has an address is not emailed (step-state.ts NOT_STARTED_RESULTS). The emails
   *  it would have had are recorded as steps that never run, with this as their result, so the merchant sees why. */
  notEmailed?: string;
  /** Absent or null when the charge could not be read; the columns stay null. */
  chargeFacts?: ChargeFacts | null;
}

const INTAKE_STATUS = {
  start: FAILED_PAYMENT_STATUS_ACTIVE,
  wait: FAILED_PAYMENT_STATUS_STRIPE_RETRYING,
  none: FAILED_PAYMENT_STATUS_UNRECOVERED,
} as const;

/** A new failure: claim + the failed_payments row and, when its sequence starts now or is recorded as not emailed, its recovery_steps. */
export function buildIntakeBatch(db: Db, input: IntakeBatchInput): MoneyWriteBatch {
  const claim = buildWebhookClaim(db, input.claim);
  const fpInsert = db.insert(failedPayments).values({
    id: input.failedPaymentId,
    accountId: input.accountId,
    stripeConnectionId: input.stripeConnectionId,
    stripeEventId: input.stripeEventId,
    stripeInvoiceId: input.invoiceId,
    stripeCustomerId: input.customerId,
    subscriptionId: input.subscriptionId,
    customerEmail: input.customerEmail,
    customerName: input.customerName,
    planName: input.purchase,
    amountCents: input.amountCents,
    currency: input.currency,
    declineCode: input.declineCode,
    declineCategory: input.declineCategory,
    status: INTAKE_STATUS[input.sequence],
    detectedAt: input.detectedAt,
    resolvedAt: input.sequence === "none" ? input.takenInAt : null,
    processor: "stripe",
    processorPaymentId: input.invoiceId,
    processorCustomerId: input.customerId,
    kind: input.paymentKind,
    stripePaymentLinkId: input.paymentLinkId ?? null,
    ...input.chargeFacts,
  });
  if (input.sequence !== "start" && !input.notEmailed) return [claim, fpInsert];

  const stepInserts = buildRecoveryStepInserts(
    db,
    planRecoverySteps({
      failedPaymentId: input.failedPaymentId,
      accountId: input.accountId,
      declineCategory: input.declineCategory,
      detectedAt: input.takenInAt,
      failedAt: input.detectedAt,
      kind: input.paymentKind,
      billingPeriod: input.billingPeriod,
    }),
    input.notEmailed,
  );
  return [claim, fpInsert, ...stepInserts];
}

export interface SequenceStartBatchInput {
  claim: WebhookClaimInput;
  failedPaymentId: string;
  accountId: string;
  declineCategory: DeclineCategory;
  /** THE SCHEDULE ANCHOR: when Stripe gave up, not when the payment first failed. */
  startedAt: Date;
  billingPeriod: BillingPeriod | null;
  /** Written only when known, so a promotion never erases what intake stored. */
  declineCode?: string | null;
  purchase?: string | null;
  /** Fresh charge facts from the final attempt, written when read. */
  chargeFacts?: ChargeFacts | null;
}

/**
 * Stripe has stopped retrying: flip a `stripe_retrying` row to `active` and plan its sequence, with the claim. A second
 * promotion is stopped by the caller's payment-scoped idempotency key (recovery-handlers.ts startSequenceNow).
 */
export function buildSequenceStartBatch(db: Db, input: SequenceStartBatchInput): MoneyWriteBatch {
  const claim = buildWebhookClaim(db, input.claim);
  // The steps' category is stored with the flip, so the row and its cadence cannot disagree.
  const flip = db
    .update(failedPayments)
    .set({
      status: FAILED_PAYMENT_STATUS_ACTIVE,
      declineCategory: input.declineCategory,
      ...(input.declineCode ? { declineCode: input.declineCode } : {}),
      ...(input.purchase ? { planName: input.purchase } : {}),
      ...input.chargeFacts,
    })
    .where(
      and(
        eq(failedPayments.id, input.failedPaymentId),
        eq(failedPayments.accountId, input.accountId),
        eq(failedPayments.status, FAILED_PAYMENT_STATUS_STRIPE_RETRYING),
      ),
    );
  const stepInserts = buildRecoveryStepInserts(
    db,
    planRecoverySteps({
      failedPaymentId: input.failedPaymentId,
      accountId: input.accountId,
      declineCategory: input.declineCategory,
      detectedAt: input.startedAt,
      billingPeriod: input.billingPeriod,
    }),
  );
  return [claim, flip, ...stepInserts];
}

export interface DeclineRefreshInput {
  accountId: string;
  failedPaymentId: string;
  declineCode: string | null;
  declineCategory: DeclineCategory;
  networkAdviceCode: string | null;
  networkDeclineCode: string | null;
}

/**
 * A Foxhound retry was declined: store what it said so the steps still to run read the newest category and network
 * advice. Only on a row still `active`: a payment recovered or stopped meanwhile keeps its record.
 */
export function buildDeclineRefreshBatch(db: Db, input: DeclineRefreshInput): MoneyWriteBatch {
  return [
    db
      .update(failedPayments)
      .set({
        declineCategory: input.declineCategory,
        ...(input.declineCode ? { declineCode: input.declineCode } : {}),
        networkAdviceCode: input.networkAdviceCode,
        networkDeclineCode: input.networkDeclineCode,
      })
      .where(
        and(
          eq(failedPayments.id, input.failedPaymentId),
          eq(failedPayments.accountId, input.accountId),
          eq(failedPayments.status, FAILED_PAYMENT_STATUS_ACTIVE),
        ),
      ),
  ];
}

export interface RecoverBatchInput {
  /** Absent when the payment was read from Stripe with no event behind it (recovery-write.ts). */
  claim?: WebhookClaimInput;
  accountId: string;
  failedPaymentId: string;
  amountPaidCents: number;
  currency: string;
  recoveredAt: Date;
  attribution: ResolvedAttribution;
  recoveredByStepId: string | null;
  recoveryMethod: string;
  idempotencyKey: string;
  chargeFee?: RecoveredChargeFee | null;
  /** A one-time payment paid by a DIFFERENT PaymentIntent than the one that failed: that PaymentIntent's id, kept on
   *  the row (processor_payment_id) so a later refund or dispute of it finds this recovery. */
  paidByPaymentIntentId?: string;
}

/** Claim + flip failed_payments to recovered (this webhook OWNS that status, never a cron) + record the recovery. */
export function buildRecoverBatch(db: Db, input: RecoverBatchInput): MoneyWriteBatch {
  const { claim, amountPaidCents, paidByPaymentIntentId, ...recoveryInput } = input;
  // Conditional so a replay or concurrent event touches zero rows.
  const statusFlip = db
    .update(failedPayments)
    .set({
      status: "recovered",
      resolvedAt: input.recoveredAt,
      ...(paidByPaymentIntentId ? { processorPaymentId: paidByPaymentIntentId } : {}),
    })
    .where(
      and(
        eq(failedPayments.id, input.failedPaymentId),
        eq(failedPayments.accountId, input.accountId),
        inArray(failedPayments.status, [...RECOVERABLE_FAILED_PAYMENT_STATUSES]),
      ),
    );
  const writes: MoneyWriteBatch = [
    statusFlip,
    ...buildRecoveryBatch(db, { ...recoveryInput, amountCents: amountPaidCents }),
  ];
  return claim ? [buildWebhookClaim(db, claim), ...writes] : writes;
}

/**
 * charge.refunded: claim + the refund marker on failed_payments + the recovered_payments stamp. refunded_at is stamped
 * only once the charge is FULLY refunded, which takes the recovery out of billing. Stripe's figure is cumulative and
 * may arrive out of order, so the amount only grows (max) and the first full refund's time is kept.
 */
export function buildRefundStampBatch(
  db: Db,
  input: {
    claim: WebhookClaimInput;
    accountId: string;
    failedPaymentId: string;
    at: Date;
    refundedCents: number;
    full: boolean;
  },
): MoneyWriteBatch {
  const at = input.at.getTime();
  return [
    buildWebhookClaim(db, input.claim),
    db
      .update(failedPayments)
      .set({
        refundSignalCents: sql`max(coalesce(${failedPayments.refundSignalCents}, 0), ${input.refundedCents})`,
        ...(input.full
          ? { refundSignalAt: sql`coalesce(${failedPayments.refundSignalAt}, ${at})` }
          : {}),
      })
      .where(
        and(
          eq(failedPayments.id, input.failedPaymentId),
          eq(failedPayments.accountId, input.accountId),
        ),
      ),
    db
      .update(recoveredPayments)
      .set({
        refundedCents: sql`max(${recoveredPayments.refundedCents}, ${input.refundedCents})`,
        ...(input.full
          ? { refundedAt: sql`coalesce(${recoveredPayments.refundedAt}, ${at})` }
          : {}),
      })
      .where(
        and(
          eq(recoveredPayments.failedPaymentId, input.failedPaymentId),
          eq(recoveredPayments.accountId, input.accountId),
        ),
      ),
  ];
}

export interface InvoluntaryStopInput {
  claim: WebhookClaimInput;
  accountId: string;
  failedPaymentIds: string[];
  now: Date;
}

/** Claim + stop each payment's recovery through buildStopRecoveryBatch, the one active-to-canceled transition, which a raced or redelivered stop cannot repeat. */
export function buildInvoluntaryStopBatch(db: Db, input: InvoluntaryStopInput): MoneyWriteBatch {
  return [
    buildWebhookClaim(db, input.claim),
    ...input.failedPaymentIds.flatMap((failedPaymentId) =>
      buildStopRecoveryBatch(db, {
        accountId: input.accountId,
        failedPaymentId,
        now: input.now,
      }),
    ),
  ];
}

export interface WinbackStartInput {
  claim: WebhookClaimInput;
  accountId: string;
  stripeConnectionId: string | null;
  stripeCustomerId: string;
  stripeSubscriptionId: string;
  customerEmail: string;
  customerName: string | null;
  planName: string | null;
  amountCents: number | null;
  currency: string | null;
  cancelReason: string | null;
  canceledAt: Date;
  /** Step-1 override from the Intelligence gate. Undefined = the default. */
  step1OffsetHours?: number;
}

/**
 * Claim + the win-back sequence + its steps. Exactly-once is structural: the UNIQUE index on (account_id,
 * stripe_subscription_id) makes a redelivery roll the whole batch back, and executeMoneyWrite reports applied=false.
 */
export function buildWinbackStartBatch(db: Db, input: WinbackStartInput): MoneyWriteBatch {
  const sequenceId = crypto.randomUUID();
  const steps = planWinbackSteps({
    winBackSequenceId: sequenceId,
    accountId: input.accountId,
    canceledAt: input.canceledAt,
    step1OffsetHours: input.step1OffsetHours,
  });
  return [
    buildWebhookClaim(db, input.claim),
    db.insert(winBackSequences).values({
      id: sequenceId,
      accountId: input.accountId,
      stripeConnectionId: input.stripeConnectionId,
      stripeCustomerId: input.stripeCustomerId,
      stripeSubscriptionId: input.stripeSubscriptionId,
      customerEmail: input.customerEmail,
      customerName: input.customerName,
      planName: input.planName,
      amountCents: input.amountCents,
      currency: input.currency,
      cancelReason: input.cancelReason,
      status: WINBACK_STATUS.ACTIVE,
      createdAt: input.canceledAt,
    }),
    ...steps.map((step) =>
      db.insert(winBackSteps).values({
        winBackSequenceId: step.winBackSequenceId,
        accountId: step.accountId,
        stepNumber: step.stepNumber,
        scheduledAt: step.scheduledAt,
      }),
    ),
  ];
}
