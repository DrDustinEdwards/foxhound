import {
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_STRIPE_RETRYING,
  type DeclineCategory,
} from "~/lib/constants";
import { issueCreditNoteForEvidence, REFUND_CREDIT_DESCRIPTION } from "~/lib/billing/credit-note";
import { refundedRecoveryIdsFor } from "~/lib/billing/credit-evidence-ids";
import { executeMoneyWrite } from "~/lib/money/execute";
import {
  applyNetworkAdvice,
  classifyDecline,
  isHardDecline,
  pickDeclineCode,
} from "~/lib/recovery/decline";
import { buildCandidateUpsert, isInsideLeadWindow } from "~/lib/cron/expiring-cards";
import type { BillingPeriod } from "~/lib/recovery/schedule";
import { stripeDate } from "~/lib/stripe/time";

import {
  buildWebhookClaim,
  buildIntakeBatch,
  buildInvoluntaryStopBatch,
  buildRefundStampBatch,
  buildSequenceStartBatch,
  type ChargeFacts,
} from "./batches";
import {
  claimOnly,
  commitBatch,
  type IntentOf,
  type WebhookContext,
  type WebhookOutcome,
  writeOutcome,
} from "./handler-context";
import {
  resolveExpiringCard,
  resolveRecoveredChargeFee,
  type DeclineFacts,
  resolveFailureFacts,
} from "./connected-reads";
import { recordRecovery } from "./recovery-write";
import {
  findActiveFailedPayment,
  findRecoverableFailedPayment,
  isNewCardDecline,
  resolveRefundedFailedPayment,
  tryWinbackReactivationFromInvoice,
} from "./lookups";

/** The charge's code over the event's, then the network advice over the code. Pure. */
export function bestDecline(
  eventCode: string | null,
  facts: DeclineFacts | null,
  stored?: { declineCategory: string; networkAdviceCode: string | null },
): {
  declineCode: string | null;
  declineCategory: DeclineCategory;
  chargeFacts: ChargeFacts | null;
} {
  const declineCode = pickDeclineCode([facts?.declineCode, eventCode]);
  const fromCode =
    declineCode || !stored
      ? classifyDecline(declineCode)
      : (stored.declineCategory as DeclineCategory);
  const advice = facts ? facts.networkAdviceCode : (stored?.networkAdviceCode ?? null);
  return {
    declineCode,
    declineCategory: applyNetworkAdvice(fromCode, advice),
    chargeFacts: facts
      ? {
          networkAdviceCode: facts.networkAdviceCode,
          networkDeclineCode: facts.networkDeclineCode,
          cardFunding: facts.cardFunding,
          cardBrand: facts.cardBrand,
          cardCountry: facts.cardCountry,
        }
      : null,
  };
}

/** Paid or void: Stripe has nothing left to collect on the invoice. */
function invoiceClosed(status: string | null): boolean {
  return status === "paid" || status === "void";
}

/** Receipt stands in only for an event built without a created time. */
function failedAt(ctx: WebhookContext): Date {
  return stripeDate(ctx.event.created as number | undefined) ?? ctx.receivedAt;
}

/** It failed at the event's created time; Foxhound takes it in on receipt, which can be hours or days later. */
export function intakeIdentity(ctx: WebhookContext, failedPaymentId: string) {
  return {
    claim: ctx.claim,
    failedPaymentId,
    accountId: ctx.accountId,
    stripeConnectionId: ctx.connectionId,
    stripeEventId: ctx.event.id,
    detectedAt: failedAt(ctx),
    takenInAt: ctx.receivedAt,
  };
}

/**
 * Starts a sequence parked in stripe_retrying, anchored on now rather than the original failure. KEYED ON THE
 * PAYMENT, NOT THE EVENT, so two events that both find it parked cannot each start one.
 */
async function startSequenceNow(
  ctx: WebhookContext,
  failedPaymentId: string,
  decline: ReturnType<typeof bestDecline>,
  billingPeriod: BillingPeriod | null,
  purchase: string | null,
): Promise<WebhookOutcome> {
  const { env, receivedAt, accountId, claim } = ctx;
  const { applied } = await executeMoneyWrite(env, {
    accountId,
    idempotencyKey: `sequence-start:${failedPaymentId}`,
    build: (db) =>
      buildSequenceStartBatch(db, {
        claim,
        failedPaymentId,
        accountId,
        ...decline,
        startedAt: receivedAt,
        billingPeriod,
        purchase,
      }),
  });
  return writeOutcome(applied);
}

export async function handleIntake(
  ctx: WebhookContext,
  intent: IntentOf<"intake">,
): Promise<WebhookOutcome> {
  const { env, accountId, connectionId } = ctx;
  // Stripe emits one payment_failed per collection attempt: the first creates the row, a later one promotes it out of
  // stripe_retrying or is a no-op claim.
  const existing = await findActiveFailedPayment(env, accountId, intent.invoiceId);
  if (existing && existing.status !== FAILED_PAYMENT_STATUS_STRIPE_RETRYING) {
    return claimOnly(ctx, "duplicate_attempt");
  }
  // A new card charged after the sequence ran out, and declined: the same failure, not a fresh one to chase again.
  if (!existing && (await isNewCardDecline(env, accountId, intent.invoiceId, failedAt(ctx)))) {
    return claimOnly(ctx, "new_card_declined");
  }
  // Read first: the cadence is planned from the best category known, and an invoice since paid or voided opens no
  // dunning.
  const facts = await resolveFailureFacts(env, connectionId, intent.invoiceId);
  if (invoiceClosed(facts.invoiceStatus)) return claimOnly(ctx, "invoice_closed");
  const decline = bestDecline(intent.declineCode, facts.decline, existing ?? undefined);
  const purchase = facts.purchase ?? intent.purchase;
  // A hard decline starts now even with a Stripe attempt scheduled (decline.ts isHardDecline).
  const startSequence = intent.stripeGaveUp || isHardDecline(decline.declineCategory);
  if (existing) {
    if (!startSequence) return claimOnly(ctx, "stripe_still_retrying");
    // Anchored on now, which is what makes "Foxhound starts when Stripe stops" true.
    return startSequenceNow(ctx, existing.id, decline, intent.billingPeriod, purchase);
  }
  const failedPaymentId = crypto.randomUUID();
  return writeOutcome(
    await commitBatch(ctx, (db) =>
      buildIntakeBatch(db, {
        ...intakeIdentity(ctx, failedPaymentId),
        invoiceId: intent.invoiceId,
        customerId: intent.customerId,
        subscriptionId: intent.subscriptionId,
        customerEmail: intent.customerEmail,
        customerName: intent.customerName,
        purchase,
        amountCents: intent.amountCents,
        currency: intent.currency,
        paymentKind: intent.paymentKind,
        billingPeriod: intent.billingPeriod,
        ...decline,
        sequence: startSequence ? "start" : "wait",
      }),
    ),
  );
}

export async function handleStripeGaveUp(
  ctx: WebhookContext,
  intent: IntentOf<"stripe_gave_up">,
): Promise<WebhookOutcome> {
  const { env, accountId, connectionId } = ctx;
  const existing = await findActiveFailedPayment(env, accountId, intent.invoiceId);
  if (!existing || existing.status !== FAILED_PAYMENT_STATUS_STRIPE_RETRYING) {
    return claimOnly(ctx, existing ? "sequence_already_started" : "no_failed_payment");
  }
  const facts = await resolveFailureFacts(env, connectionId, intent.invoiceId);
  return startSequenceNow(
    ctx,
    existing.id,
    bestDecline(null, facts.decline, existing),
    intent.billingPeriod,
    facts.purchase ?? intent.purchase,
  );
}

// The stop claims only an 'active' row; one parked in stripe_retrying has no steps to run.
export async function handleInvoiceVoided(
  ctx: WebhookContext,
  intent: IntentOf<"invoice_voided">,
): Promise<WebhookOutcome> {
  const { env, accountId } = ctx;
  const existing = await findActiveFailedPayment(env, accountId, intent.invoiceId);
  if (!existing || existing.status !== FAILED_PAYMENT_STATUS_ACTIVE) {
    return claimOnly(ctx, existing ? "sequence_not_started" : "no_failed_payment");
  }
  return stopRecovery(ctx, [existing.id]);
}

/** Claims the event in the same write. */
export async function stopRecovery(
  ctx: WebhookContext,
  failedPaymentIds: string[],
): Promise<WebhookOutcome> {
  const { receivedAt, accountId, claim } = ctx;
  return writeOutcome(
    await commitBatch(ctx, (db) =>
      buildInvoluntaryStopBatch(db, { claim, accountId, failedPaymentIds, now: receivedAt }),
    ),
  );
}

export async function handleRecover(
  ctx: WebhookContext,
  intent: IntentOf<"recover">,
): Promise<WebhookOutcome> {
  const { env, receivedAt, accountId, connectionId } = ctx;
  await tryWinbackReactivationFromInvoice(env, {
    accountId,
    connectionId,
    customerId: intent.customerId,
    subscriptionId: intent.subscriptionId,
    now: receivedAt,
  });

  // When the customer paid, not when the event arrived: a late or replayed
  // event must not let a later click or card update claim the payment.
  const recoveredAt = intent.paidAt ?? receivedAt;
  const failedPaymentId = await findRecoverableFailedPayment(env, accountId, intent.invoiceId);
  if (!failedPaymentId) {
    // A normal renewal payment (no active failure): nothing to recover, claim only.
    return claimOnly(ctx, "no_active_failure");
  }
  // Read outside the batch, since the Durable Object makes no Stripe call. A failed read leaves the fee columns null;
  // billing reads only the gross amount.
  const chargeFee = await resolveRecoveredChargeFee(env, connectionId, intent.invoiceId);
  return recordRecovery(ctx, {
    failedPaymentId,
    amountPaidCents: intent.amountPaidCents,
    currency: intent.currency,
    recoveredAt,
    chargeFee,
  });
}

export async function handleRecordExpiringCard(
  ctx: WebhookContext,
  intent: IntentOf<"record_expiring_card">,
): Promise<WebhookOutcome> {
  const { env, receivedAt, accountId, connectionId, claim } = ctx;
  // The upsert rides the claim's batch so a replayed event cannot double-write.
  const card = await resolveExpiringCard(env, connectionId, intent);
  if (!card) return claimOnly(ctx, "no_card");
  if (!isInsideLeadWindow(card.expMonth, card.expYear, receivedAt)) {
    return claimOnly(ctx, "card_outside_lead_window");
  }
  return writeOutcome(
    await commitBatch(ctx, (db) => [
      buildWebhookClaim(db, claim),
      buildCandidateUpsert(
        db,
        {
          accountId,
          connectionId,
          stripeCustomerId: intent.customerId,
          customerEmail: intent.customerEmail,
          customerName: intent.customerName,
          cardBrand: card.brand,
          cardLast4: card.last4,
          expiresMonth: card.expMonth,
          expiresYear: card.expYear,
        },
        receivedAt,
      ),
    ]),
  );
}

export async function handleStampRefund(
  ctx: WebhookContext,
  intent: IntentOf<"stamp_refund">,
): Promise<WebhookOutcome> {
  const { env, receivedAt, accountId, connectionId, claim } = ctx;
  // resolveRefundedFailedPayment THROWS on a transient failure on purpose: claiming a refund that could not be stamped
  // overcharges the merchant, so it stays unclaimed and 500s for redelivery.
  const refundedFailedPaymentId = await resolveRefundedFailedPayment(
    env,
    accountId,
    connectionId,
    intent.paymentIntentId,
  );
  if (!refundedFailedPaymentId) {
    return claimOnly(ctx, "refund_not_ours");
  }
  const applied = await commitBatch(ctx, (db) =>
    buildRefundStampBatch(db, {
      claim,
      accountId,
      failedPaymentId: refundedFailedPaymentId,
      at: receivedAt,
      refundedCents: intent.refundedCents,
      full: intent.full,
    }),
  );

  // THE CLAWBACK, AFTER THE STAMP COMMITS: it needs a Stripe call, and must never unwind the refund's record.
  if (applied) {
    for (const recoveredPaymentId of await refundedRecoveryIdsFor(env, refundedFailedPaymentId)) {
      await issueCreditNoteForEvidence(
        env,
        { recoveredPaymentId },
        { now: receivedAt, description: REFUND_CREDIT_DESCRIPTION },
      );
    }
  }
  return writeOutcome(applied);
}
