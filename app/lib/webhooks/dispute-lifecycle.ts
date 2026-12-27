// The dispute lifecycle between intake and resolution. Only charge.dispute.closed with won or lost resolves a dispute
// and snapshots a fee (buildDisputeResolutionUpdate); warning_closed only closes an inquiry.

import { and, eq, isNull, lt, notInArray, or } from "drizzle-orm";

import type { Db, MoneyWriteBatch } from "~/db";
import { disputeBalanceTransactions, disputes } from "~/db";
import { buildStagedEvidenceSync } from "~/lib/disputes/evidence-files.server";
import { RESOLVED_DISPUTE_STATES } from "~/lib/disputes/labels";
import type { DisputeFundsMovement } from "~/lib/disputes/stripe-dispute";

import { buildWebhookClaim, type WebhookClaimInput } from "./batches";
import {
  commitBatch,
  type IntentOf,
  type WebhookContext,
  type WebhookOutcome,
  writeOutcome,
} from "./handler-context";

const OPEN_ONLY = notInArray(disputes.state, [...RESOLVED_DISPUTE_STATES]);

/** A redelivery adds nothing (unique index on the Stripe id). No conflict target, so it holds with that index on the
 *  id alone or, from migration 0110, on the account and the id. */
function buildFundsInserts(
  db: Db,
  input: {
    accountId: string;
    stripeDisputeId: string;
    funds: DisputeFundsMovement[];
    recordedAt: Date;
  },
) {
  return input.funds.map((f) =>
    db
      .insert(disputeBalanceTransactions)
      .values({
        accountId: input.accountId,
        stripeDisputeId: input.stripeDisputeId,
        stripeBalanceTransactionId: f.stripeBalanceTransactionId,
        kind: f.kind,
        amountCents: f.amountCents,
        feeCents: f.feeCents,
        currency: f.currency,
        occurredAt: f.occurredAt,
        createdAt: input.recordedAt,
      })
      .onConflictDoNothing(),
  );
}

/** Only an open row, and only by an event newer than the last applied. Staged evidence is kept only until something is
 *  submitted; after that it is what was submitted. */
function buildDisputeUpdatedBatch(
  db: Db,
  input: {
    claim: WebhookClaimInput;
    accountId: string;
    intent: IntentOf<"dispute_updated">;
    recordedAt: Date;
  },
): MoneyWriteBatch {
  const { intent } = input;
  const target = and(
    eq(disputes.stripeDisputeId, intent.stripeDisputeId),
    eq(disputes.accountId, input.accountId),
    OPEN_ONLY,
    or(isNull(disputes.stripeSyncedAt), lt(disputes.stripeSyncedAt, intent.eventCreatedAt)),
  )!;
  return [
    buildWebhookClaim(db, input.claim),
    // Ahead of the row's own update, which moves stripe_synced_at past this event.
    ...(intent.submissionCount === 0
      ? buildStagedEvidenceSync(db, {
          accountId: input.accountId,
          dispute: target,
          staged: intent.stagedEvidence,
          now: intent.eventCreatedAt,
        })
      : []),
    db
      .update(disputes)
      .set({
        status: intent.status,
        evidenceDeadline: intent.evidenceDeadline,
        stripeHasEvidence: intent.hasEvidence,
        stripeSubmissionCount: intent.submissionCount,
        amountCents: intent.amountCents,
        reason: intent.reason,
        stripeSyncedAt: intent.eventCreatedAt,
      })
      .where(target),
    ...buildFundsInserts(db, {
      ...input,
      stripeDisputeId: intent.stripeDisputeId,
      funds: intent.funds,
    }),
  ];
}

/** Keyed on the Stripe dispute id, so it records before intake has written the dispute row. */
function buildDisputeFundsBatch(
  db: Db,
  input: {
    claim: WebhookClaimInput;
    accountId: string;
    intent: IntentOf<"dispute_funds">;
    recordedAt: Date;
  },
): MoneyWriteBatch {
  return [
    buildWebhookClaim(db, input.claim),
    ...buildFundsInserts(db, {
      ...input,
      stripeDisputeId: input.intent.stripeDisputeId,
      funds: input.intent.funds,
    }),
  ];
}

/** No fee, credit note or notice: nothing was won or lost. */

function buildInquiryClosedBatch(
  db: Db,
  input: { claim: WebhookClaimInput; accountId: string; stripeDisputeId: string; closedAt: Date },
): MoneyWriteBatch {
  return [
    buildWebhookClaim(db, input.claim),
    db
      .update(disputes)
      .set({ state: "inquiry_closed", status: "warning_closed", resolvedAt: input.closedAt })
      .where(
        and(
          eq(disputes.stripeDisputeId, input.stripeDisputeId),
          eq(disputes.accountId, input.accountId),
          OPEN_ONLY,
        ),
      ),
  ];
}

export async function handleDisputeUpdated(
  ctx: WebhookContext,
  intent: IntentOf<"dispute_updated">,
): Promise<WebhookOutcome> {
  const { accountId, claim, receivedAt } = ctx;
  return writeOutcome(
    await commitBatch(ctx, (db) =>
      buildDisputeUpdatedBatch(db, { claim, accountId, intent, recordedAt: receivedAt }),
    ),
  );
}

export async function handleDisputeFunds(
  ctx: WebhookContext,
  intent: IntentOf<"dispute_funds">,
): Promise<WebhookOutcome> {
  const { accountId, claim, receivedAt } = ctx;
  return writeOutcome(
    await commitBatch(ctx, (db) =>
      buildDisputeFundsBatch(db, { claim, accountId, intent, recordedAt: receivedAt }),
    ),
  );
}

export async function handleInquiryClosed(
  ctx: WebhookContext,
  intent: IntentOf<"inquiry_closed">,
): Promise<WebhookOutcome> {
  const { accountId, claim, receivedAt } = ctx;
  return writeOutcome(
    await commitBatch(ctx, (db) =>
      buildInquiryClosedBatch(db, {
        claim,
        accountId,
        stripeDisputeId: intent.stripeDisputeId,
        closedAt: receivedAt,
      }),
    ),
  );
}
