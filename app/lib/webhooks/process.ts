import type Stripe from "stripe";

import { chargeNewCard } from "~/lib/cron/new-card";

import { handleCustomerDeleted, isDeletedCustomer } from "./customer-deleted";
import { claimEventWithoutPayload } from "./batches";
import { cardChangeOf, classifyStripeEvent } from "./events";
import { claimOnly, type WebhookContext, type WebhookOutcome } from "./handler-context";
import { handleDisputeResolved, handleStampDispute } from "./dispute-handlers";
import {
  handleAccountHealth,
  handleAppUninstalled,
  handleConnectionDeauthorized,
} from "./account-handlers";
import { handleDisputeFunds, handleDisputeUpdated, handleInquiryClosed } from "./dispute-lifecycle";
import { handleEarlyFraudWarning } from "./fraud-warning-handlers";
import type { WebhookIntent } from "./intent";
import {
  handleIntake,
  handleRecordExpiringCard,
  handleRecover,
  handleStampRefund,
  handleStripeGaveUp,
  handleInvoiceVoided,
} from "./recovery-handlers";
import { handleOneTimeCanceled, handleOneTimeFailed, handleOneTimePaid } from "./one-time-handlers";
import { handleRenewalCardCheck } from "./renewal-check";
import { handleWinbackReactivate, handleWinbackStart } from "./winback-handlers";
import { handleRecordSubscriptionChange } from "./intelligence-handlers";
import { hasDisconnectedConnection, resolveConnection } from "./lookups";

// Each handler reads what it needs first (safe: the per-account Durable Object serializes the write), then commits
// the claim and its side effects as one atomic batch.

export type { WebhookOutcome } from "./handler-context";

export async function processConnectedWebhook(
  env: Env,
  event: Stripe.Event,
  receivedAt: Date,
): Promise<WebhookOutcome> {
  const connectedAccountId = event.account ?? null;
  if (!connectedAccountId) {
    return { status: "ignored", reason: "no_connected_account" };
  }
  // Only an explicit false is test mode.
  const livemode = event.livemode !== false;
  const resolved = await resolveConnection(env, connectedAccountId, livemode);
  if (!resolved) {
    try {
      // Disconnected here: answer 200 but claim NOTHING, or a refund, dispute or recovery in the gap is lost for good.
      if (
        event.type !== "account.application.deauthorized" &&
        (await hasDisconnectedConnection(env, connectedAccountId, livemode))
      ) {
        return { status: "ignored", reason: "disconnected_account" };
      }
      // Unknown account: claimed by a plain insert, not a money write, so replays short-circuit.
      const claimed = await claimEventWithoutPayload(env, event, receivedAt);
      // A live Connect endpoint gets test-mode events too: one with no test install never mails or bills anyone.
      if (!livemode)
        return claimed ? { status: "ignored", reason: "test_mode" } : { status: "duplicate" };
    } catch (err) {
      return {
        status: "error",
        message: err instanceof Error ? err.message : "webhook claim error",
      };
    }
    return { status: "ignored", reason: "unknown_account" };
  }
  // Resolved in the event's mode, so a test-mode event here belongs to a test install.
  const { accountId, connectionId } = resolved;
  const ctx: WebhookContext = {
    env,
    event,
    receivedAt,
    accountId,
    connectionId,
    claim: {
      stripeEventId: event.id,
      eventType: event.type,
      accountId,
      receivedAt,
      payload: event,
    },
    idempotencyKey: `webhook:${event.id}`,
  };

  try {
    const intent = classifyStripeEvent(event);
    // An event about someone the merchant has deleted is acted on, when it still means something, but its payload
    // is not kept: the scrub of their stored events has been and gone.
    const named = (event.data.object as { customer?: string | { id?: string } | null }).customer;
    const customerId = typeof named === "string" ? named : named?.id;
    const deleted =
      intent.kind !== "ignore" &&
      intent.kind !== "customer_deleted" &&
      !!customerId &&
      (await isDeletedCustomer(env, accountId, customerId));
    if (deleted) ctx.claim = { ...ctx.claim, payload: {} };
    const outcome = await handleIntent(ctx, intent, deleted);
    // A changed card is charged after the event's own write. On a redelivery too: the first delivery may have died
    // between its claim and the charge, and a step another run made is left to that run. chargeNewCard never throws.
    const change = cardChangeOf(event);
    if (!change || outcome.status === "error") return outcome;
    return (await chargeNewCard(env, accountId, change)) > 0 ? { status: "applied" } : outcome;
  } catch (err) {
    // Money path: surface so the endpoint 500s and Stripe retries (the batch is
    // atomic + idempotent, so a retry is safe). Never include token material.
    return { status: "error", message: err instanceof Error ? err.message : "webhook error" };
  }
}

async function handleIntent(
  ctx: WebhookContext,
  intent: WebhookIntent,
  deleted: boolean,
): Promise<WebhookOutcome> {
  // An ignored event keeps its claim but not its payload, so no address or email is held for nothing.
  if (intent.kind === "ignore") return await claimOnly(ctx, intent.reason, { keepPayload: false });

  if (intent.kind === "customer_deleted") return await handleCustomerDeleted(ctx, intent);
  // An event from before the deletion that arrives after it would write the person back.
  if (
    deleted &&
    (intent.kind === "intake" ||
      intent.kind === "record_expiring_card" ||
      intent.kind === "record_subscription_change" ||
      intent.kind === "renewal_card_check" ||
      intent.kind === "winback_start")
  ) {
    return await claimOnly(ctx, "customer_deleted", { keepPayload: false });
  }

  if (intent.kind === "intake") return await handleIntake(ctx, intent);
  if (intent.kind === "one_time_failed") return await handleOneTimeFailed(ctx, intent);
  if (intent.kind === "one_time_paid") return await handleOneTimePaid(ctx, intent);
  if (intent.kind === "one_time_canceled") return await handleOneTimeCanceled(ctx, intent);
  if (intent.kind === "stripe_gave_up") return await handleStripeGaveUp(ctx, intent);
  if (intent.kind === "invoice_voided") return await handleInvoiceVoided(ctx, intent);
  if (intent.kind === "winback_reactivate") return await handleWinbackReactivate(ctx, intent);
  if (intent.kind === "recover") return await handleRecover(ctx, intent);
  if (intent.kind === "record_expiring_card") return await handleRecordExpiringCard(ctx, intent);
  if (intent.kind === "renewal_card_check") return await handleRenewalCardCheck(ctx, intent);
  if (intent.kind === "stamp_dispute") return await handleStampDispute(ctx, intent);
  if (intent.kind === "dispute_resolved") return await handleDisputeResolved(ctx, intent);
  if (intent.kind === "dispute_updated") return await handleDisputeUpdated(ctx, intent);
  if (intent.kind === "dispute_funds") return await handleDisputeFunds(ctx, intent);
  if (intent.kind === "inquiry_closed") return await handleInquiryClosed(ctx, intent);
  if (intent.kind === "winback_start") return await handleWinbackStart(ctx, intent);
  if (intent.kind === "record_subscription_change")
    return await handleRecordSubscriptionChange(ctx, intent);
  if (intent.kind === "account_health") return await handleAccountHealth(ctx, intent);
  if (intent.kind === "connection_deauthorized") return await handleConnectionDeauthorized(ctx);
  if (intent.kind === "app_uninstalled") return await handleAppUninstalled(ctx);
  if (intent.kind === "early_fraud_warning") return await handleEarlyFraudWarning(ctx, intent);
  return await handleStampRefund(ctx, intent);
}
