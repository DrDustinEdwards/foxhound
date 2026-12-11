import { errorMessage } from "@dustinedwards/site-runtime/log";

import { getDb, subscriptionChanges, type Db, type MoneyWriteBatch } from "~/db";
import { rescoreCustomer } from "~/lib/intelligence/score-inputs.server";

import { buildWebhookClaim, type WebhookClaimInput } from "./batches";
import {
  commitBatch,
  type IntentOf,
  type WebhookContext,
  type WebhookOutcome,
} from "./handler-context";

/** The claim plus one subscription_changes row per change. The rows are not
 *  money; they ride the claim's batch, as the expiring-card candidate does, so
 *  a replayed event cannot record twice. */
export function buildSubscriptionChangeBatch(
  db: Db,
  claim: WebhookClaimInput,
  accountId: string,
  intent: IntentOf<"record_subscription_change">,
  now: Date,
): MoneyWriteBatch {
  return [
    buildWebhookClaim(db, claim),
    ...intent.changes.map((c) =>
      db.insert(subscriptionChanges).values({
        accountId,
        stripeCustomerId: intent.customerId,
        stripeSubscriptionId: intent.subscriptionId,
        stripeEventId: claim.stripeEventId,
        kind: c.kind,
        cancelAt: c.cancelAt,
        resumesAt: c.resumesAt,
        previousMrrCents: c.previousMrrCents,
        currentMrrCents: c.currentMrrCents,
        currency: c.previousMrrCents === null ? null : intent.currency,
        occurredAt: intent.occurredAt,
        createdAt: now,
      }),
    ),
  ];
}

/**
 * customer.subscription.updated with a change Intelligence tracks: record it, then re-score the
 * customer so the alerts on the next recovery tick see it (rescoreCustomer).
 */
export async function handleRecordSubscriptionChange(
  ctx: WebhookContext,
  intent: IntentOf<"record_subscription_change">,
): Promise<WebhookOutcome> {
  const { env, receivedAt, accountId, claim } = ctx;
  const applied = await commitBatch(ctx, (db) =>
    buildSubscriptionChangeBatch(db, claim, accountId, intent, receivedAt),
  );
  if (!applied) return { status: "duplicate" };
  try {
    await rescoreCustomer(getDb(env), accountId, intent.customerId, receivedAt);
  } catch (err) {
    console.error(
      `subscription change re-score failed for account ${accountId}:`,
      errorMessage(err),
    );
  }
  return { status: "applied" };
}
