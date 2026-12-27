// account.updated (the account's health) and account.application.deauthorized (the grant revoked).

import { and, eq, isNull, lt, or } from "drizzle-orm";
import { getDb, stripeConnections } from "~/db";
import { disconnectConnectionLocal } from "~/lib/admin/merchant-cancel.server";
import { newHealthProblems } from "~/lib/stripe/account-health";
import { sendAccountHealthNotice } from "~/lib/stripe/account-health.server";

import { buildWebhookClaim } from "./batches";
import {
  claimOnly,
  commitBatch,
  type IntentOf,
  type WebhookContext,
  type WebhookOutcome,
  writeOutcome,
} from "./handler-context";

/** Tells the merchant only of a problem the stored state did not have. */
export async function handleAccountHealth(
  ctx: WebhookContext,
  intent: IntentOf<"account_health">,
): Promise<WebhookOutcome> {
  const { env, event, accountId, connectionId, claim } = ctx;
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
  if (!prev || (prev.healthUpdatedAt != null && prev.healthUpdatedAt >= intent.observedAt)) {
    return claimOnly(ctx, "stale_account_event");
  }

  const applied = await commitBatch(ctx, (db) => [
    buildWebhookClaim(db, claim),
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
  ]);
  if (!applied) return { status: "duplicate" };

  const problems = newHealthProblems(prev, intent.health);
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

/** An event for a Stripe account not held live never reaches here: process.ts claims and ignores it. */
export async function handleConnectionDeauthorized(ctx: WebhookContext): Promise<WebhookOutcome> {
  const { env, event, receivedAt, accountId, connectionId, claim } = ctx;
  // A grant revoked before this connection was made was an earlier one's (the uninstall before a reinstall, read
  // back with the history). Stripe dates events to the second, so the whole second must fall before the connection.
  const [connection] = await getDb(env)
    .select({ connectedAt: stripeConnections.connectedAt })
    .from(stripeConnections)
    .where(eq(stripeConnections.id, connectionId))
    .limit(1);
  if (connection?.connectedAt && (event.created + 1) * 1000 <= connection.connectedAt.getTime()) {
    return claimOnly(ctx, "revoked_before_this_connection", { keepPayload: false });
  }
  // A connection Foxhound already disconnected keeps its first stamp.
  await disconnectConnectionLocal(getDb(env), accountId, connectionId, receivedAt);
  return writeOutcome(await commitBatch(ctx, (db) => [buildWebhookClaim(db, claim)]));
}

/** Disconnects only a connection the app made. */
export async function handleAppUninstalled(ctx: WebhookContext): Promise<WebhookOutcome> {
  const [connection] = await getDb(ctx.env)
    .select({ kind: stripeConnections.kind })
    .from(stripeConnections)
    .where(eq(stripeConnections.id, ctx.connectionId))
    .limit(1);
  if (connection?.kind === "app") return handleConnectionDeauthorized(ctx);
  return claimOnly(ctx, "app_uninstalled_oauth_kept");
}
