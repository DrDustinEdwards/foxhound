// Win-back intents of the connected-account webhook: reactivation and sequence
// start. Dispatched from process.ts.

import { getDb } from "~/db";
import { readOverdueInvoice } from "~/lib/billing/overdue";
import { DAY_MS, WINBACK_RECENT_RESOLVED_DAYS } from "~/lib/constants";
import { recordOutcome } from "~/lib/engine/outcomes";
import { reactivateWinbackSequence } from "~/lib/recovery/winback-reactivation.server";

import { buildWebhookClaim, buildWinbackStartBatch } from "./batches";
import {
  claimOnly,
  commitBatch,
  type IntentOf,
  type WebhookContext,
  type WebhookOutcome,
  writeOutcome,
} from "./handler-context";
import { resolveConnectedCustomer } from "./connected-reads";
import { stopRecovery } from "./recovery-handlers";
import { findWinbackSequence, resolveWinbackStep1Offset } from "./lookups";
import {
  cancelWaitingNewCardCharges,
  hasRecentlyResolvedFailedPayment,
  listActiveFailedPaymentIds,
} from "./subscription-payments";

export async function handleWinbackReactivate(
  ctx: WebhookContext,
  intent: IntentOf<"winback_reactivate">,
): Promise<WebhookOutcome> {
  const { env, receivedAt, accountId, claim } = ctx;
  // THE REACTIVATION, PRIMARY PATH: the sequence id Foxhound put on the Checkout Session.
  const outcome = await reactivateWinbackSequence(env, {
    accountId,
    sequenceId: intent.sequenceId,
    now: receivedAt,
  });
  if (!(await commitBatch(ctx, (db) => [buildWebhookClaim(db, claim)]))) {
    return { status: "duplicate" };
  }
  return outcome.status === "reactivated"
    ? { status: "applied" }
    : { status: "ignored", reason: `winback_${outcome.status}` };
}

export async function handleWinbackStart(
  ctx: WebhookContext,
  intent: IntentOf<"winback_start">,
): Promise<WebhookOutcome> {
  const { env, receivedAt, accountId, connectionId, claim } = ctx;
  const ended = {
    accountId,
    connectionId,
    customerId: intent.customerId,
    subscriptionId: intent.subscriptionId,
  };
  await cancelWaitingNewCardCharges(env, ended);
  // 1. INVOLUNTARY CHURN. A customer whose card failed on this subscription did not choose to leave it, so its
  //    recovery stops and no win-back starts.
  const involuntaryIds = await listActiveFailedPaymentIds(env, ended);
  if (involuntaryIds.length > 0) {
    const stopped = await stopRecovery(ctx, involuntaryIds);
    return stopped.status === "applied"
      ? { status: "ignored", reason: "involuntary_churn" }
      : stopped;
  }

  // 2. NOT THE CUSTOMER'S CHOICE, or nothing the merchant still sells (winback-offer.ts).
  if (intent.refusal) return claimOnly(ctx, `winback_${intent.refusal}`);

  // 3. RECENTLY CHASED: a payment of this subscription canceled or recovered within
  //    WINBACK_RECENT_RESOLVED_DAYS keeps us from chasing again for the same thing.
  const recentlyResolved = await hasRecentlyResolvedFailedPayment(
    env,
    ended,
    receivedAt.getTime() - WINBACK_RECENT_RESOLVED_DAYS * DAY_MS,
  );
  if (recentlyResolved) {
    return claimOnly(ctx, "recently_resolved");
  }

  // 4. REPLAY GUARD: one win-back sequence per canceled subscription, ever. This SELECT is
  //    the cheap pre-check; the real guarantee is the unique index, which
  //    makes a concurrent redelivery roll the whole batch back.
  const existing = await findWinbackSequence(env, accountId, intent.subscriptionId);
  if (existing) {
    return claimOnly(ctx, "winback_exists");
  }

  // An unpaid Foxhound bill starts no new work (billing/overdue.ts).
  if (await readOverdueInvoice(getDb(env), accountId, receivedAt)) {
    return claimOnly(ctx, "bill_overdue");
  }

  // 5. THE EMAIL GATE: a sequence with nobody to mail is three dead rows. The read is
  //    best-effort, so a Stripe failure ignores rather than 500s.
  const customer = await resolveConnectedCustomer(env, connectionId, intent.customerId);
  const customerEmail = customer?.email;
  if (!customerEmail) {
    return claimOnly(ctx, "no_customer_email");
  }

  // 6. The flagged branch needs `winback_priority` in recommended_action; a customer without it
  // takes the unflagged 4h branch.
  const step1OffsetHours = await resolveWinbackStep1Offset(env, accountId, intent.customerId);

  const applied = await commitBatch(ctx, (db) =>
    buildWinbackStartBatch(db, {
      claim,
      accountId,
      stripeConnectionId: connectionId,
      stripeCustomerId: intent.customerId,
      stripeSubscriptionId: intent.subscriptionId,
      customerEmail,
      customerName: customer?.name ?? null,
      planName: intent.planName,
      amountCents: intent.amountCents,
      currency: intent.currency,
      cancelReason: intent.cancelReason,
      canceledAt: receivedAt,
      step1OffsetHours,
    }),
  );
  if (applied) {
    await recordOutcome(env, {
      accountId,
      product: "recovery",
      eventType: "winback_sequence_started",
      outcome: "started",
      eventData: {
        amountCents: intent.amountCents,
        currency: intent.currency,
        cancelReason: intent.cancelReason,
      },
      idempotencyKey: `winback-started:${intent.subscriptionId}`,
      outcomeAt: receivedAt,
    });
  }
  return writeOutcome(applied);
}
