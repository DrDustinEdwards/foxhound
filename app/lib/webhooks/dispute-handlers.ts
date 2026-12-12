import { and, eq, isNull } from "drizzle-orm";
import { disputes, getDb } from "~/db";
import { mergeEvidence, readDisputeIntakeContext } from "~/lib/disputes/context.server";
import { buildEvidenceFacts, draftDisputeEvidence, withStripeFacts } from "~/lib/disputes/evidence";
import { isDisputeResolved } from "~/lib/disputes/labels";
import { sendDisputeCreatedNotice, sendDisputeOutcomeNotice } from "~/lib/disputes/notices.server";
import { readDisputeProductDescription, readDisputesEnabled } from "~/lib/disputes/queries.server";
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

import { buildDisputeIntakeBatch, buildDisputeResolutionBatch } from "./dispute-batches";
import {
  claimOnly,
  commitBatch,
  type IntentOf,
  type WebhookContext,
  type WebhookOutcome,
  writeOutcome,
} from "./handler-context";
import { findDisputeByStripeId, resolveDisputedRecovery } from "./lookups";

/**
 * The stamp is its own small batch through the money-write Durable Object, keyed on the dispute and
 * guarded on the column still being empty, so it is written once and never moves; the notice module
 * itself writes nothing. Never throws.
 */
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

export async function handleStampDispute(
  ctx: WebhookContext,
  intent: IntentOf<"stamp_dispute">,
): Promise<WebhookOutcome> {
  const { env, accountId, connectionId, claim } = ctx;
  // The claim still commits, so a redelivery stays a duplicate.
  if (!(await readDisputesEnabled(getDb(env), accountId))) {
    console.log(
      `dispute ${intent.stripeDisputeId}: Disputes is off for account ${accountId}; not created`,
    );
    return claimOnly(ctx, "disputes_disabled");
  }
  const linked = await resolveDisputedRecovery(
    env,
    accountId,
    connectionId,
    intent.paymentIntentId,
  );
  const stripeContext = await readDisputeIntakeContext(env, {
    accountId,
    connectionId,
    stripeDisputeId: intent.stripeDisputeId,
    chargeId: intent.chargeId,
    customerId: linked?.failedPayment.stripeCustomerId ?? null,
    amountCents: intent.amountCents,
    currency: intent.currency,
    reason: intent.reason,
  });
  const facts = withStripeFacts(
    buildEvidenceFacts(
      linked?.failedPayment ?? null,
      linked?.steps ?? [],
      await readDisputeProductDescription(getDb(env), accountId),
    ),
    stripeContext.context,
    intent.currency,
  );
  const evidence = mergeEvidence(
    stripeContext.evidence,
    await draftDisputeEvidence(env, facts, {
      source: "dispute_evidence",
      accountId,
      relatedId: intent.stripeDisputeId,
    }),
  );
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
      stripeCustomerId: linked?.failedPayment.stripeCustomerId ?? stripeContext.context.customerId,
      customerEmail: linked?.failedPayment.customerEmail ?? stripeContext.context.customerEmail,
      customerName: linked?.failedPayment.customerName ?? stripeContext.context.customerName,
      amountCents: intent.amountCents,
      currency: intent.currency,
      reason: intent.reason,
      status: intent.status,
      evidenceDeadline: intent.evidenceDeadline,
      createdAt: intent.createdAt,
      linkedFailedPaymentId: linked?.failedPayment.id ?? null,
      evidence,
      contextColumns: stripeContext.columns,
    }),
  );
  // THE NEW-DISPUTE NOTICE, after the intake has committed and changing nothing about it; on a
  // redelivery, for the row the first delivery wrote.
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
  // A CHARGEBACK ON A RECOVERED PAYMENT credits that recovery's fee if it was already invoiced,
  // keyed on the fee line exactly as a refund is, so a refund and a dispute on the same payment
  // still credit it once. Only on `applied`, as the refund path: a failure here is picked up by the
  // daily credit-note-retry sweep, which reads the same disputed_at stamp.
  if (applied && linked) {
    for (const recoveredPaymentId of await disputedRecoveryIdsFor(env, linked.failedPayment.id)) {
      await issueCreditNoteForEvidence(
        env,
        { recoveredPaymentId },
        { now: intent.createdAt, description: CHARGEBACK_CREDIT_DESCRIPTION },
      );
    }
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
    // The created event may never have reached this account (it went to an install that was since
    // removed or relinked), and a retry would wait for it for good. So read the dispute from the
    // connected Stripe account and intake it the way the created event would, then resolve it.
    const imported = await importDisputeFromStripe(
      env,
      accountId,
      intent.stripeDisputeId,
      receivedAt,
    );
    if (imported.status === "imported" || imported.status === "already_imported") {
      dispute = await findDisputeByStripeId(env, accountId, intent.stripeDisputeId);
    }
    // Still no row (Stripe cannot find it, no usable connection, or the created event is in flight):
    // leave the event unclaimed, so Stripe's retry and the missed-event sweep pick it up. Claiming
    // would mark it handled and the dispute would stay open for good.
    if (!dispute) return { status: "error", message: "dispute_not_found" };
  }
  if (isDisputeResolved(dispute.state)) {
    const outcome = await claimOnly(ctx, "already_resolved");
    // A dispute the merchant ACCEPTED is resolved before Stripe's closing event arrives.
    if (outcome.status !== "duplicate") await notifyDisputeOutcome(env, accountId, dispute.id);
    return outcome;
  }
  // THE CAP IS CONVERTED HERE, BEFORE THE BATCH: it needs a Stripe FX quote, and an external call
  // cannot ride the money batch. A failed quote is recorded and the fee is left unsnapshotted, so
  // the dispute resolves either way and an unpriced win is not billable until it can be priced.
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

  // A lost dispute credits any fee line it carries, after the commit, never unwinding it, keyed on
  // the fee line. So a fee is billed only on a won dispute, and this credit finds nothing to credit
  // on a dispute that reaches here unresolved.
  if (applied && !intent.won) {
    await issueCreditNoteForEvidence(
      env,
      { disputeId: dispute.id },
      { now: receivedAt, description: DISPUTE_CREDIT_DESCRIPTION },
    );
  }
  // THE WON OR LOST NOTICE, after the resolution has committed.
  if (applied) await notifyDisputeOutcome(env, accountId, dispute.id);
  return writeOutcome(applied);
}
