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

// Each side effect commits with the webhook_events CLAIM through the per-account money-write DO.

export interface WebhookClaimInput {
  stripeEventId: string;
  eventType: string;
  accountId: string | null;
  receivedAt: Date;
  payload: unknown;
}

/** Stored without any client_secret: a PaymentIntent's or SetupIntent's secret can still confirm it. */
function withoutClientSecrets(payload: unknown): unknown {
  return JSON.parse(
    JSON.stringify(payload ?? {}, (key, value) => (key === "client_secret" ? undefined : value)),
  );
}

/** `processed: true` because it commits atomically with the side effects. */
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
 * For an event that resolved to nothing we own; the payload is never kept. False when already claimed. Anything else
 * throws, so the route 500s and Stripe retries.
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

/** Stored when intake could read the charge. */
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
  /** So the card-update page resolves the right connection for an account with several. */
  stripeConnectionId: string;
  stripeEventId: string;
  invoiceId: string;
  customerId: string;
  subscriptionId: string | null;
  customerEmail: string;
  customerName: string | null;
  /** As the customer's emails name it; null when Stripe holds no name. */
  purchase: string | null;
  amountCents: number;
  currency: string;
  declineCode: string | null;
  declineCategory: DeclineCategory;
  /** Only an invoice Stripe charges itself is planned with retries. */
  paymentKind: PaymentKind;
  /** The sequence is planned inside it. */
  billingPeriod?: BillingPeriod | null;
  /** The Payment Link a checkout payment came from. */
  paymentLinkId?: string | null;
  /** Stripe's failure time, never moved: the dashboard measures days-to-recover and failures-per-day from it. */
  detectedAt: Date;
  /** THE SCHEDULE ANCHOR of a sequence that starts now (not detectedAt, so a failure read days late never sends all its emails at once), and the resolved time of one recorded as not emailed. */
  takenInAt: Date;
  /**
   * "start": Stripe has stopped retrying or the decline is hard. "wait": Stripe is still retrying. "none": a one-time
   * payment nobody can be emailed about, recorded as not recovered; a later payment can still recover it.
   */
  sequence: "start" | "wait" | "none";
  /** With "none": why a payment that has an address is not emailed. Its emails are recorded as steps that never run,
   *  with this as their result, so the merchant sees why. */
  notEmailed?: string;
  /** Absent or null when the charge could not be read. */
  chargeFacts?: ChargeFacts | null;
}

const INTAKE_STATUS = {
  start: FAILED_PAYMENT_STATUS_ACTIVE,
  wait: FAILED_PAYMENT_STATUS_STRIPE_RETRYING,
  none: FAILED_PAYMENT_STATUS_UNRECOVERED,
} as const;

/** Steps are written only when the sequence starts now or is recorded as not emailed. */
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

/** A second promotion is stopped by the caller's payment-scoped idempotency key. */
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
  /** Absent when the payment was read from Stripe with no event behind it. */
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
  /** The DIFFERENT PaymentIntent that paid a one-time payment, kept on the row so a later refund or dispute of it
   *  finds this recovery. */
  paidByPaymentIntentId?: string;
}

/** This webhook OWNS the recovered status, never a cron. */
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
 * refunded_at is stamped only on a FULL refund, which takes the recovery out of billing. Stripe's figure is
 * cumulative and may arrive out of order, so the amount only grows and the first full refund's time is kept.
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

/** buildStopRecoveryBatch is the one active-to-canceled transition, so a redelivery cannot repeat it. */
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
  /** From the Intelligence gate. Undefined = the default. */
  step1OffsetHours?: number;
}

/** Exactly-once: the UNIQUE index on (account_id, stripe_subscription_id) rolls a redelivery's whole batch back. */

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
