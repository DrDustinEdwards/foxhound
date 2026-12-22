import { data } from "react-router";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import { SYNC_RESULT_MESSAGES } from "~/components/sync-dispute-link";
import { getDb } from "~/db";
import { buildEvidenceFacts, draftDisputeEvidence, withStripeFacts } from "~/lib/disputes/evidence";
import { readDisputeProductDescription, readDisputesEnabled } from "~/lib/disputes/queries.server";
import { disputeIntakeFields, isStripeDisputeId } from "~/lib/disputes/stripe-dispute";
import { executeMoneyWrite } from "~/lib/money/execute";
import { canReachConnection, reachConnection } from "~/lib/stripe/connection-client";
import { findActiveConnection } from "~/lib/stripe/connections.server";
import { mergeEvidence, readDisputeIntakeContext } from "./context.server";
import { buildDisputeIntakeBatch } from "~/lib/webhooks/dispute-batches";
import { resolveDisputedRecovery } from "~/lib/webhooks/lookups";

// Importing one dispute by its Stripe id, for a dispute the webhook missed.
//   1. The claim key is `manual_dispute:{stripeDisputeId}`: stable however many
//      times the merchant clicks, so two clicks collapse in the per-account
//      money DO, whose seen-set and webhook_events unique index both key on it.
//   2. The write goes through buildDisputeIntakeBatch, the same builder the
//      charge.dispute.created webhook uses, so an imported dispute is
//      indistinguishable downstream from a webhook-imported one.
//   3. `disputes_account_stripe_dispute_uq` is the backstop when the two paths race:
//      their claim keys differ, so the dispute INSERT collides instead, the
//      batch rolls back, and SerialMoneyCommitter reads it as applied=false.
//      Either order converges on one row.

/**
 * The webhook_events.event_type recorded for a manual import, so the claim row
 * says what it was rather than impersonating a Stripe event.
 */
export const MANUAL_CLAIM_EVENT_TYPE = "foxhound.dispute.manual_import";

/**
 * The money-DO idempotency key AND the webhook_events claim id for importing
 * one dispute. Derived from the dispute id ALONE: no clock, no randomness, no
 * account, so two clicks in the same second and two clicks a week apart produce
 * the same key and collapse to one row.
 */
export function manualImportClaimKey(stripeDisputeId: string): string {
  return `manual_dispute:${stripeDisputeId}`;
}

export type ManualImportResult =
  | { status: "imported"; disputeId: string }
  | { status: "already_imported" }
  | { status: "invalid_id" }
  | { status: "disputes_disabled" }
  | { status: "not_connected" }
  | { status: "not_found" };

/**
 * Import one dispute by its Stripe id into `accountId`.
 *
 * The connected account's OAuth access token IS an API key for that account, so
 * retrieving a dispute belonging to somebody else's Stripe account fails at
 * Stripe with a not-found and never reaches a write.
 */
export async function importDisputeFromStripe(
  env: Env,
  accountId: string,
  rawDisputeId: string,
  now: Date,
): Promise<ManualImportResult> {
  const stripeDisputeId = rawDisputeId.trim();
  if (!isStripeDisputeId(stripeDisputeId)) return { status: "invalid_id" };
  if (!(await readDisputesEnabled(getDb(env), accountId))) {
    console.info(
      `manual dispute import ${stripeDisputeId}: Disputes is off for account ${accountId}; not created`,
    );
    return { status: "disputes_disabled" };
  }

  const connection = await findActiveConnection(getDb(env), accountId);
  if (!canReachConnection(connection)) return { status: "not_connected" };
  const stripe = await reachConnection(env, connection);

  let fields;
  try {
    const dispute = await stripe.disputes.retrieve(stripeDisputeId);
    fields = disputeIntakeFields(dispute, now);
  } catch (err) {
    // Stripe's 404 (resource_missing): a dispute on another account, a typo, or
    // a deleted object. The same answer to the merchant and the same non-event
    // to the ledger: nothing is written.
    if (isStripeNotFound(err)) return { status: "not_found" };
    throw err;
  }
  // A dispute carrying no charge is the webhook parser's own `no_charge`
  // ignore. There is nothing to attach evidence or a recovery link to.
  if (!fields) return { status: "not_found" };

  // The same enrichment seam the webhook runs, so the imported row carries the
  // recovery link and the grounded evidence a webhook-imported one would.
  const linked = await resolveDisputedRecovery(
    env,
    accountId,
    connection.id,
    fields.paymentIntentId,
  );
  const stripeContext = await readDisputeIntakeContext(env, {
    accountId,
    connectionId: connection.id,
    stripeDisputeId: fields.stripeDisputeId,
    chargeId: fields.chargeId,
    customerId: linked?.failedPayment.stripeCustomerId ?? null,
    amountCents: fields.amountCents,
    currency: fields.currency,
    reason: fields.reason,
  });
  const facts = withStripeFacts(
    buildEvidenceFacts(
      linked?.failedPayment ?? null,
      linked?.steps ?? [],
      await readDisputeProductDescription(getDb(env), accountId),
    ),
    stripeContext.context,
    fields.currency,
  );
  const evidence = mergeEvidence(
    stripeContext.evidence,
    await draftDisputeEvidence(env, facts, {
      source: "dispute_evidence",
      accountId,
      relatedId: fields.stripeDisputeId,
    }),
  );

  const disputeId = crypto.randomUUID();
  const { applied } = await executeMoneyWrite(env, {
    accountId,
    idempotencyKey: manualImportClaimKey(fields.stripeDisputeId),
    build: (db) =>
      buildDisputeIntakeBatch(db, {
        claim: {
          stripeEventId: manualImportClaimKey(fields.stripeDisputeId),
          eventType: MANUAL_CLAIM_EVENT_TYPE,
          accountId,
          receivedAt: now,
          payload: { stripeDisputeId: fields.stripeDisputeId, source: "manual_import" },
        },
        disputeId,
        accountId,
        stripeConnectionId: connection.id,
        stripeDisputeId: fields.stripeDisputeId,
        stripeChargeId: fields.chargeId,
        stripePaymentIntentId: fields.paymentIntentId,
        stripeCustomerId:
          linked?.failedPayment.stripeCustomerId ?? stripeContext.context.customerId,
        customerEmail: linked?.failedPayment.customerEmail ?? stripeContext.context.customerEmail,
        customerName: linked?.failedPayment.customerName ?? stripeContext.context.customerName,
        amountCents: fields.amountCents,
        currency: fields.currency,
        reason: fields.reason,
        status: fields.status,
        evidenceDeadline: fields.evidenceDeadline,
        createdAt: fields.createdAt,
        linkedFailedPaymentId: linked?.failedPayment.id ?? null,
        evidence,
        contextColumns: stripeContext.columns,
      }),
  });

  // applied=false is the convergence, not a failure: either this exact import
  // already ran (the claim key collided) or the dispute is already on the books
  // from the webhook (the unique index collided and rolled the batch back).
  return applied ? { status: "imported", disputeId } : { status: "already_imported" };
}

/** Stripe's answer for an object that does not exist on this account. */
function isStripeNotFound(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { statusCode?: unknown; code?: unknown };
  return e.statusCode === 404 || e.code === "resource_missing";
}

/** The manual import as a route's answer, the one both the disputes list and a dispute's page post: the outcome in words, or a 500 with one line for the merchant (a transient Stripe or D1 failure throws and writes nothing). */
export async function syncDisputeAnswer(
  env: Env,
  accountId: string,
  posted: FormDataEntryValue | null,
) {
  try {
    const result = await importDisputeFromStripe(
      env,
      accountId,
      typeof posted === "string" ? posted : "",
      new Date(),
    );
    return data({ sync: SYNC_RESULT_MESSAGES[result.status] });
  } catch (err) {
    logEvent("dispute_sync_failed", { error: errorMessage(err) }, { level: "error" });
    return data(
      { sync: { ok: false, message: "Could not import the dispute. Please try again." } },
      { status: 500 },
    );
  }
}
