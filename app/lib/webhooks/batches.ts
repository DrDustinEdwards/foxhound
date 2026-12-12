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
import { planRecoverySteps } from "~/lib/recovery/schedule";
import { buildStopRecoveryBatch } from "~/lib/recovery/manual-action-batches.server";
import { planWinbackSteps, WINBACK_STATUS } from "~/lib/recovery/winback";

// The atomic DO batches for connected-account webhooks. Each side effect commits with the
// webhook_events CLAIM in ONE batch through the per-account money-write DO, keyed by account_id.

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
 * Claim an event that resolved to nothing we own via a plain insert (not a money write): the id and
 * type are the claim, the payload (customer name, email, address) is never kept. Returns false when
 * the event was already claimed, with or without an account: idempotent on the unique index for a
 * claim with no account, and an event an account already claimed is not claimed again here. Anything
 * else throws, so the route 500s and Stripe retries instead of a 200 that drops the event.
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

/** The declined charge's network and card facts, stored on the failed payment
 *  when intake could read the charge. */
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
  /**
   * The stripe_connections row this failed payment belongs to: recorded so the card-update page
   * (app/routes/utility/card-update.tsx) can resolve the CORRECT connection for an account with
   * more than one, instead of an arbitrary active one.
   */
  stripeConnectionId: string;
  stripeEventId: string;
  invoiceId: string;
  customerId: string;
  /** The invoice's subscription, when it has one. */
  subscriptionId: string | null;
  customerEmail: string;
  customerName: string | null;
  amountCents: number;
  currency: string;
  declineCode: string | null;
  declineCategory: DeclineCategory;
  /** What failed (failed_payments.kind). Only an invoice Stripe charges itself is planned with retries. */
  paymentKind: PaymentKind;
  /** The Payment Link a checkout payment came from (failed_payments.stripe_payment_link_id). */
  paymentLinkId?: string | null;
  /** When the payment failed, as Stripe recorded it (the failure event's created time), shown as the row's date.
   *  Recorded once and never moved, including when the sequence is planned later: the dashboard measures
   *  days-to-recover and failures-per-day from it, so moving it would rewrite history to say the payment failed
   *  on the day Stripe gave up. */
  detectedAt: Date;
  /** When Foxhound took the failure in. THE SCHEDULE ANCHOR of a sequence that starts now, and the resolved time of
   *  one recorded as not emailed. Not detectedAt: a failure read days late (the history read when an account is
   *  linked) still gets its first email an hour after Foxhound sees it, never all of them at once. */
  takenInAt: Date;
  /**
   * "start": the sequence starts now, because Stripe has stopped retrying or the decline is hard and Stripe will
   * not retry it on this card (decline.ts isHardDecline). "wait": Stripe is still retrying. "none": a one-time
   * payment nobody can be emailed about (no address on it, or the merchant turned those emails off), recorded as
   * not recovered from the start, with no step. A later payment can still recover it.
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

/**
 * A new failure: claim + insert the failed_payments row and, when its sequence starts now or is
 * recorded as not emailed, its recovery_steps. All atomic.
 */
export function buildIntakeBatch(db: Db, input: IntakeBatchInput): MoneyWriteBatch {
  const claim = buildWebhookClaim(db, input.claim);
  const fpInsert = db.insert(failedPayments).values({
    id: input.failedPaymentId,
    accountId: input.accountId,
    stripeConnectionId: input.stripeConnectionId,
    stripeEventId: input.stripeEventId,
    stripeInvoiceId: input.invoiceId,
    stripeCustomerId: input.customerId,
    customerEmail: input.customerEmail,
    customerName: input.customerName,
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
      kind: input.paymentKind,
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
  /** THE SCHEDULE ANCHOR: the moment Stripe gave up, not the moment the payment first failed. */
  startedAt: Date;
  /** The decline code the category came from, written only when one is known
   *  so a promotion never erases the code intake stored. */
  declineCode?: string | null;
  /** Fresh charge facts from the final attempt, written when read. */
  chargeFacts?: ChargeFacts | null;
}

/**
 * Stripe has stopped retrying: flip a `stripe_retrying` row to `active` and plan its sequence,
 * atomically with the claim. What actually stops it is the caller's idempotency key, which is
 * scoped to the PAYMENT rather than the event (recovery-handlers.ts startSequenceNow), so the money Durable Object treats
 * a second promotion of the same payment as already done.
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
 * A Foxhound retry was declined: store what that decline said, so the steps still to run read the
 * newest category and network advice (the tick loads both from the row). The decline code is
 * written only when the error carried one, as the sequence-start flip does. Only on a row still
 * `active`: a payment recovered or stopped meanwhile keeps its record, and nothing else rides this
 * batch for a zero-row match to leak into.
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

/**
 * invoice.payment_succeeded: claim + flip failed_payments active->recovered (this webhook OWNS the
 * recovered status, never a cron) + record the recovery (recovered_payments + outcomes, attributed
 * or free baseline). All atomic.
 */
export function buildRecoverBatch(db: Db, input: RecoverBatchInput): MoneyWriteBatch {
  // Conditional so a replay or concurrent event touches zero rows.
  const statusFlip = db
    .update(failedPayments)
    .set({
      status: "recovered",
      resolvedAt: input.recoveredAt,
      ...(input.paidByPaymentIntentId ? { processorPaymentId: input.paidByPaymentIntentId } : {}),
    })
    .where(
      and(
        eq(failedPayments.id, input.failedPaymentId),
        eq(failedPayments.accountId, input.accountId),
        inArray(failedPayments.status, [...RECOVERABLE_FAILED_PAYMENT_STATUSES]),
      ),
    );
  const recovery = buildRecoveryBatch(db, {
    accountId: input.accountId,
    failedPaymentId: input.failedPaymentId,
    amountCents: input.amountPaidCents,
    currency: input.currency,
    recoveredAt: input.recoveredAt,
    attribution: input.attribution,
    recoveredByStepId: input.recoveredByStepId,
    recoveryMethod: input.recoveryMethod,
    idempotencyKey: input.idempotencyKey,
    chargeFee: input.chargeFee,
  });
  const writes: MoneyWriteBatch = [statusFlip, ...recovery];
  return input.claim ? [buildWebhookClaim(db, input.claim), ...writes] : writes;
}

/**
 * charge.refunded: claim + the refund MARKER on failed_payments + the recovered_payments stamp, in
 * one atomic batch, so a claim without its marker is impossible. A full refund means no fee.
 * refunded_at is stamped only once the charge is FULLY refunded, which takes the recovery out of
 * billing altogether. Stripe sends a cumulative figure on every event and may deliver them out of
 * order, so the amount only ever grows (max) and the first full refund's time is kept.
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

/** claim-only batch: a verified event we resolved to nothing actionable, still claimed so replays short-circuit. */
export function buildClaimOnlyBatch(db: Db, claim: WebhookClaimInput): MoneyWriteBatch {
  return [buildWebhookClaim(db, claim)];
}

export interface InvoluntaryStopInput {
  claim: WebhookClaimInput;
  accountId: string;
  failedPaymentIds: string[];
  now: Date;
}

/**
 * Claim + stop each payment's recovery through buildStopRecoveryBatch, the one active-to-canceled
 * transition: its status UPDATE claims on `status = 'active'` and its steps UPDATE runs only where
 * that claim landed, so a raced or redelivered stop cannot resolve a payment twice.
 */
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
 * customer.subscription.deleted: claim + the win-back sequence + its steps, all atomic.
 * EXACTLY-ONCE IS STRUCTURAL, not a second mechanism: win_back_sequences carries a real UNIQUE
 * index on (account_id, stripe_subscription_id) (win_back_sequences_account_subscription_uq), so a
 * redelivery's insert violates it, the whole atomic batch rolls back INCLUDING the steps and the
 * claim, and executeMoneyWrite reports applied=false.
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
