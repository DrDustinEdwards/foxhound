// The connected account's own intents of the connected-account webhook: account.updated, the Stripe
// account's health, and account.application.deauthorized, the grant revoked.

import { and, eq, isNull, lt, or } from "drizzle-orm";
import { getDb, stripeConnections } from "~/db";
import { disconnectConnectionLocal } from "~/lib/admin/merchant-cancel.server";
import { executeMoneyWrite } from "~/lib/money/execute";
import { newHealthProblems, type AccountHealth } from "~/lib/stripe/account-health";
import { sendAccountHealthNotice } from "~/lib/stripe/account-health.server";

import { buildClaimOnlyBatch } from "./batches";
import {
  claimOnly,
  type IntentOf,
  type WebhookContext,
  type WebhookOutcome,
} from "./handler-context";

/**
 * Store the account's latest health on its connection and, when the event shows a problem the
 * stored state did not have, tell the merchant once.
 */
export async function handleAccountHealth(
  ctx: WebhookContext,
  intent: IntentOf<"account_health">,
): Promise<WebhookOutcome> {
  const { env, event, accountId, connectionId, claim, idempotencyKey } = ctx;
  const [prev] = await getDb(env)
    .select({
      chargesEnabled: stripeConnections.chargesEnabled,
      payoutsEnabled: stripeConnections.payoutsEnabled,
      disabledReason: stripeConnections.disabledReason,
      pastDueCount: stripeConnections.pastDueCount,
      currentDeadline: stripeConnections.currentDeadline,
      healthUpdatedAt: stripeConnections.healthUpdatedAt,
    })
    .from(stripeConnections)
    .where(and(eq(stripeConnections.id, connectionId), eq(stripeConnections.accountId, accountId)))
    .limit(1);
  const stale =
    !prev || (prev.healthUpdatedAt != null && prev.healthUpdatedAt >= intent.observedAt);

  const { applied } = await executeMoneyWrite(env, {
    accountId,
    idempotencyKey,
    build: (db) =>
      stale
        ? buildClaimOnlyBatch(db, claim)
        : [
            ...buildClaimOnlyBatch(db, claim),
            db
              .update(stripeConnections)
              .set({ ...intent.health, healthUpdatedAt: intent.observedAt })
              .where(
                and(
                  eq(stripeConnections.id, connectionId),
                  eq(stripeConnections.accountId, accountId),
                  or(
                    isNull(stripeConnections.healthUpdatedAt),
                    lt(stripeConnections.healthUpdatedAt, intent.observedAt),
                  ),
                ),
              ),
          ],
  });
  if (!applied) return { status: "duplicate" };
  if (stale) return { status: "ignored", reason: "stale_account_event" };

  const before: AccountHealth = prev;
  const problems = newHealthProblems(before, intent.health);
  if (problems.length > 0) {
    await sendAccountHealthNotice(env, {
      accountId,
      connectionId,
      stripeEventId: event.id,
      problems,
      health: intent.health,
    });
  }
  return { status: "applied" };
}

/**
 * The merchant revoked Foxhound's grant from their Stripe dashboard. An event for a Stripe account
 * Foxhound does not hold live, an audit grant included, never reaches here: process.ts claims and
 * ignores it as unknown.
 */
export async function handleConnectionDeauthorized(ctx: WebhookContext): Promise<WebhookOutcome> {
  const { env, event, receivedAt, accountId, connectionId, claim, idempotencyKey } = ctx;
  // A grant revoked before this connection was made was an earlier connection's: the uninstall before a
  // reinstall, read back with the new install's history. Stripe dates an event to the second, so the whole of
  // that second has to fall before the connection.
  const [connection] = await getDb(env)
    .select({ connectedAt: stripeConnections.connectedAt })
    .from(stripeConnections)
    .where(eq(stripeConnections.id, connectionId))
    .limit(1);
  if (connection?.connectedAt && (event.created + 1) * 1000 <= connection.connectedAt.getTime()) {
    return claimOnly(ctx, "revoked_before_this_connection", { keepPayload: false });
  }
  // A connection already disconnected (Foxhound's own revoke raced this event)
  // keeps its first stamp; the event is still claimed.
  await disconnectConnectionLocal(getDb(env), accountId, connectionId, receivedAt);
  const { applied } = await executeMoneyWrite(env, {
    accountId,
    idempotencyKey,
    build: (db) => buildClaimOnlyBatch(db, claim),
  });
  return applied ? { status: "applied" } : { status: "duplicate" };
}

/** The Stripe App uninstalled: disconnect the connection only when the app made it; otherwise just claim. */
export async function handleAppUninstalled(ctx: WebhookContext): Promise<WebhookOutcome> {
  const [connection] = await getDb(ctx.env)
    .select({ kind: stripeConnections.kind })
    .from(stripeConnections)
    .where(eq(stripeConnections.id, ctx.connectionId))
    .limit(1);
  if (connection?.kind === "app") return handleConnectionDeauthorized(ctx);
  return claimOnly(ctx, "app_uninstalled_oauth_kept");
}
