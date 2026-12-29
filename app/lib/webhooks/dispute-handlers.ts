import { and, eq, isNull } from "drizzle-orm";
import { disputes, getDb } from "~/db";
import { readDisputeIntake } from "~/lib/disputes/context.server";
import { isDisputeResolved } from "~/lib/disputes/labels";
import { sendDisputeCreatedNotice, sendDisputeOutcomeNotice } from "~/lib/disputes/notices.server";
import { readDisputesEnabled } from "~/lib/disputes/queries.server";
import { resolveDisputeCap, type ResolvedDisputeCap } from "~/lib/billing/dispute-cap";
import {
  CHARGEBACK_CREDIT_DESCRIPTION,
  DISPUTE_CREDIT_DESCRIPTION,
  issueCreditNoteForEvidence,
} from "~/lib/billing/credit-note";
import { disputedRecoveryIdsFor } from "~/lib/billing/credit-evidence-ids";
import { executeMoneyWrite } from "~/lib/money/execute";
import { importDisputeFromStripe } from "~/lib/disputes/manual-import.server";
import { errorMessage } from "@dustinedwards/site-runtime/log";

import { buildWebhookClaim } from "./batches";
import {
  buildDisputedAtStamp,
  buildDisputeIntakeBatch,
  buildDisputeResolutionBatch,
} from "./dispute-batches";
import {
  claimOnly,
  commitBatch,
  type IntentOf,
  type WebhookContext,
  type WebhookOutcome,
  writeOutcome,
} from "./handler-context";
import { findDisputeByStripeId, resolveDisputedRecovery } from "./lookups";

/** The stamp is written once, guarded on the column being empty. Never throws. */
async function notifyDisputeOutcome(env: Env, accountId: string, disputeId: string): Promise<void> {
  const notice = await sendDisputeOutcomeNotice(env, { accountId, disputeId });
  if (notice.kind !== "sent" || notice.result.status !== "sent") return;
  try {
    await executeMoneyWrite(env, {
      accountId,
      idempotencyKey: `dispute-outcome-notified:${disputeId}`,
      build: (db) => [
        db
          .update(disputes)
          .set({ outcomeNotifiedAt: new Date() })
          .where(
            and(
              eq(disputes.id, disputeId),
              eq(disputes.accountId, accountId),
              isNull(disputes.outcomeNotifiedAt),
            ),
          ),
      ],
    });
  } catch (err) {
    console.error(
      `dispute ${disputeId}: outcome_notified_at stamp failed after the notice was sent`,
      err,
    );
  }
}

/**
 * A CHARGEBACK ON A RECOVERED PAYMENT credits an already-invoiced fee, keyed on the fee line as a refund is, so the
 * two credit it once. A failure is picked up by the daily credit-note-retry sweep.
 */
async function creditChargebackFees(env: Env, failedPaymentId: string, now: Date): Promise<void> {
  for (const recoveredPaymentId of await disputedRecoveryIdsFor(env, failedPaymentId)) {
    await issueCreditNoteForEvidence(
      env,
      { recoveredPaymentId },
      { now, description: CHARGEBACK_CREDIT_DESCRIPTION },
    );
  }
}

export async function handleStampDispute(
  ctx: WebhookContext,
  intent: IntentOf<"stamp_dispute">,
): Promise<WebhookOutcome> {
  const { env, accountId, connectionId, claim } = ctx;
  // Disputes off creates no dispute, but a chargeback on a recovered payment still stops its recovery fee.
  if (!(await readDisputesEnabled(getDb(env), accountId))) {
    console.log(
      `dispute ${intent.stripeDisputeId}: Disputes is off for account ${accountId}; not created`,
    );
    const linked = await resolveDisputedRecovery(
      env,
      accountId,
      connectionId,
      intent.paymentIntentId,
    );
    if (!linked) return claimOnly(ctx, "disputes_disabled");
    const applied = await commitBatch(ctx, (db) => [
      buildWebhookClaim(db, claim),
      ...buildDisputedAtStamp(db, accountId, linked.failedPayment.id, intent.createdAt),
    ]);
    if (applied) await creditChargebackFees(env, linked.failedPayment.id, intent.createdAt);
    return applied ? { status: "ignored", reason: "disputes_disabled" } : { status: "duplicate" };
  }
  const intake = await readDisputeIntake(env, {
    accountId,
    connectionId,
    stripeDisputeId: intent.stripeDisputeId,
    chargeId: intent.chargeId,
    paymentIntentId: intent.paymentIntentId,
    customerId: null,
    amountCents: intent.amountCents,
    currency: intent.currency,
    reason: intent.reason,
    createdAt: intent.createdAt,
  });
  const disputeId = crypto.randomUUID();
  const applied = await commitBatch(ctx, (db) =>
    buildDisputeIntakeBatch(db, {
      claim,
      disputeId,
      accountId,
      stripeConnectionId: connectionId,
      stripeDisputeId: intent.stripeDisputeId,
      stripeChargeId: intent.chargeId,
      stripePaymentIntentId: intent.paymentIntentId,
      amountCents: intent.amountCents,
      currency: intent.currency,
      reason: intent.reason,
      status: intent.status,
      evidenceDeadline: intent.evidenceDeadline,
      createdAt: intent.createdAt,
      ...intake,
    }),
  );
  // After the intake commits; on a redelivery, for the row the first delivery wrote.
  const noticeFor = applied
    ? disputeId
    : await findDisputeByStripeId(env, accountId, intent.stripeDisputeId).then(
        (row) => row?.id ?? null,
        (err) => {
          console.error("dispute notice lookup on a redelivery failed", err);
          return null;
        },
      );
  if (noticeFor) {
    await sendDisputeCreatedNotice(env, { accountId, disputeId: noticeFor });
  }
  if (applied && intake.linkedFailedPaymentId) {
    await creditChargebackFees(env, intake.linkedFailedPaymentId, intent.createdAt);
  }
  return writeOutcome(applied);
}

export async function handleDisputeResolved(
  ctx: WebhookContext,
  intent: IntentOf<"dispute_resolved">,
): Promise<WebhookOutcome> {
  const { env, receivedAt, accountId, claim } = ctx;
  let dispute = await findDisputeByStripeId(env, accountId, intent.stripeDisputeId);
  if (!dispute) {
    // An account with Disputes off never creates the row, so there it is a claim-only ignore.
    if (!(await readDisputesEnabled(getDb(env), accountId))) {
      return claimOnly(ctx, "disputes_disabled");
    }
    // The created event may never have reached this account (an install since removed or relinked), so read the
    // dispute from Stripe, intake it, then resolve it.
    const imported = await importDisputeFromStripe(
      env,
      accountId,
      intent.stripeDisputeId,
      receivedAt,
    );
    if (imported.status === "imported" || imported.status === "already_imported") {
      dispute = await findDisputeByStripeId(env, accountId, intent.stripeDisputeId);
    }
    // Still no row: leave the event unclaimed, so Stripe's retry and the missed-event sweep pick it up. Claiming it
    // would leave the dispute open for good.
    if (!dispute) return { status: "error", message: "dispute_not_found" };
  }
  if (isDisputeResolved(dispute.state)) {
    const outcome = await claimOnly(ctx, "already_resolved");
    // A dispute the merchant ACCEPTED is resolved before Stripe's closing event arrives.
    if (outcome.status !== "duplicate") await notifyDisputeOutcome(env, accountId, dispute.id);
    return outcome;
  }
  // THE CAP IS CONVERTED BEFORE THE BATCH: an external FX quote cannot ride the money batch. A failed quote is
  // recorded and the dispute resolves anyway; an unpriced win is not billable.
  let cap: ResolvedDisputeCap | null = null;
  let capError: string | null = null;
  if (intent.won && dispute.submittedAt != null) {
    try {
      cap = await resolveDisputeCap(env, dispute.currency, receivedAt);
    } catch (err) {
      capError = errorMessage(err);
    }
  }

  const applied = await commitBatch(ctx, (db) =>
    buildDisputeResolutionBatch(db, {
      claim,
      accountId,
      stripeDisputeId: intent.stripeDisputeId,
      won: intent.won,
      amountCents: dispute.amountCents,
      currency: dispute.currency,
      cap,
      capError,
      foxhoundSubmitted: dispute.submittedAt != null,
      resolvedAt: receivedAt,
    }),
  );

  // A fee is billed only on a won dispute: a lost one credits any fee line, after the commit and never unwinding it.
  if (applied && !intent.won) {
    await issueCreditNoteForEvidence(
      env,
      { disputeId: dispute.id },
      { now: receivedAt, description: DISPUTE_CREDIT_DESCRIPTION },
    );
  }
  if (applied) await notifyDisputeOutcome(env, accountId, dispute.id);
  return writeOutcome(applied);
}
