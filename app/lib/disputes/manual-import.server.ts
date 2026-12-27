import { data } from "react-router";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import { SYNC_RESULT_MESSAGES } from "~/components/sync-dispute-link";
import { getDb } from "~/db";
import { readDisputesEnabled } from "~/lib/disputes/queries.server";
import { disputeIntakeFields, isStripeDisputeId } from "~/lib/disputes/stripe-dispute";
import { executeMoneyWrite } from "~/lib/money/execute";
import { canReachConnection, reachConnection } from "~/lib/stripe/connection-client";
import { findActiveConnection } from "~/lib/stripe/connections.server";
import { readDisputeIntake } from "./context.server";
import { buildDisputeIntakeBatch } from "~/lib/webhooks/dispute-batches";

// Importing one dispute by Stripe id, for one the webhook missed.
//   1. The claim key `manual_dispute:{stripeDisputeId}` is stable, so repeat clicks collapse in the money DO.
//   2. It writes through buildDisputeIntakeBatch, the webhook's builder, so the row is indistinguishable.
//   3. `disputes_account_stripe_dispute_uq` is the backstop when the two paths race: the INSERT collides, the batch
//      rolls back and applied=false.

/**
 * The webhook_events.event_type recorded for a manual import, so the claim row
 * says what it was rather than impersonating a Stripe event.
 */
export const MANUAL_CLAIM_EVENT_TYPE = "foxhound.dispute.manual_import";

/**
 * Money-DO idempotency key and webhook_events claim id. Derived from the dispute id alone.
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
 * The connected account's token is scoped to it, so another account's dispute is a Stripe not-found and never
 * reaches a write.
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
    // Another account's dispute, a typo or a deleted object: nothing is written.
    if (isStripeNotFound(err)) return { status: "not_found" };
    throw err;
  }
  // No charge: nothing to attach evidence or a recovery link to.
  if (!fields) return { status: "not_found" };

  // The same enrichment the webhook runs.
  const intake = await readDisputeIntake(env, {
    accountId,
    connectionId: connection.id,
    stripeDisputeId: fields.stripeDisputeId,
    chargeId: fields.chargeId,
    paymentIntentId: fields.paymentIntentId,
    customerId: null,
    amountCents: fields.amountCents,
    currency: fields.currency,
    reason: fields.reason,
    createdAt: fields.createdAt,
  });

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
        amountCents: fields.amountCents,
        currency: fields.currency,
        reason: fields.reason,
        status: fields.status,
        evidenceDeadline: fields.evidenceDeadline,
        createdAt: fields.createdAt,
        ...intake,
      }),
  });

  // applied=false is convergence, not failure: this import already ran, or the webhook's row exists.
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
