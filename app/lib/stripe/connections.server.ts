import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";

import { stripeConnections } from "~/db";
import type { Db } from "~/db";
import { isConstraintOn } from "~/lib/money/serializer";
import type { ConnectionCredential } from "~/lib/stripe/connection-client";

/** The one spelling of "active connection" for an account. */
export function activeConnectionWhere(accountId: string): SQL {
  // and() of defined conditions is always defined, here and below.
  return and(
    eq(stripeConnections.accountId, accountId),
    isNull(stripeConnections.disconnectedAt),
  ) as SQL;
}

/** The one live connection a Stripe account has in a mode, whichever Foxhound account holds it. */
export function activeStripeAccountWhere(stripeUserId: string, livemode: boolean): SQL {
  return and(
    eq(stripeConnections.stripeUserId, stripeUserId),
    eq(stripeConnections.livemode, livemode),
    isNull(stripeConnections.disconnectedAt),
  ) as SQL;
}

/** What a disconnect writes on a connection row. A Stripe App install's sealed tokens go with it: Foxhound cannot
 *  uninstall the app at Stripe, so they would stay usable; a reinstall writes new ones. A Connect token stays, because
 *  its grant is revoked at Stripe instead (deauthorize-retry.server.ts). The revoke is owed from this write, so a
 *  crash before the call still leaves it to the retry cron; the revoke clears the stamp. */
export function disconnectedColumns(now: Date) {
  return {
    disconnectedAt: now,
    deauthorizeFailedAt: now,
    stripeAccessToken: sql<
      string | null
    >`case when ${stripeConnections.kind} = 'app' then null else ${stripeConnections.stripeAccessToken} end`,
  };
}

/** True for a test account: one that has ever held a test-mode connection. Only a test or sandbox install of the
 *  Stripe App makes one, on an account of its own that bills nothing and mails no customer (link.server.ts), so a live
 *  connection must never join it. Not accounts.billing_exempt, which an admin also grants to a live account. */
export async function isTestAccount(db: Db, accountId: string): Promise<boolean> {
  const rows = await db
    .select({ id: stripeConnections.id })
    .from(stripeConnections)
    .where(and(eq(stripeConnections.accountId, accountId), eq(stripeConnections.livemode, false)))
    .limit(1);
  return rows.length > 0;
}

/** The row sender settings and brand voice are read from. `accountId` may be an outer query's column, for a
 *  correlated subquery. */
export function activePrimaryConnectionWhere(accountId: string | AnySQLiteColumn): SQL {
  return and(
    eq(stripeConnections.accountId, accountId),
    eq(stripeConnections.isPrimary, true),
    isNull(stripeConnections.disconnectedAt),
  ) as SQL;
}

/** A scalar subquery for the outer query's account: null when it has no live primary connection. */
export function primaryConnectionValue<T>(
  column: AnySQLiteColumn | SQL,
  accountId: AnySQLiteColumn,
) {
  return sql<T | null>`(
    select ${column} from ${stripeConnections}
    where ${activePrimaryConnectionWhere(accountId)}
    limit 1
  )`;
}

/** The name customers see mail from. Never "Support" while the account has a name, so a customer can tell whose
 *  payment the mail is about. */
export function senderNameOrAccountName(
  senderName: AnySQLiteColumn | SQL,
  accountName: AnySQLiteColumn,
) {
  return sql<string | null>`coalesce(nullif(trim(${senderName}), ''), ${accountName})`;
}

/** The connection's own sending address, only while its domain is verified: the job's `sendFrom`. */
export const verifiedSender = sql<
  string | null
>`case when ${stripeConnections.senderDomainStatus} = 'verified' then ${stripeConnections.senderAddress} end`;

/** A disconnected Connect row keeps its token until Stripe confirms the revoke, so it reads as no token here. */
export const liveAccessToken = sql<
  string | null
>`case when ${stripeConnections.disconnectedAt} is null then ${stripeConnections.stripeAccessToken} end`;

/** What stripeForConnection needs: spread it, or nest it under a key. */
export const connectionCredentialColumns = {
  kind: stripeConnections.kind,
  stripeUserId: stripeConnections.stripeUserId,
  stripeAccessToken: liveAccessToken,
  livemode: stripeConnections.livemode,
};

function selectActiveConnections(db: Db, accountId: string) {
  return db
    .select({ id: stripeConnections.id, ...connectionCredentialColumns })
    .from(stripeConnections)
    .where(activeConnectionWhere(accountId));
}

export function listActiveConnections(
  db: Db,
  accountId: string,
): Promise<({ id: string } & ConnectionCredential)[]> {
  return selectActiveConnections(db, accountId);
}

/** The earliest-connected still-active one. */
export async function findActiveConnection(
  db: Db,
  accountId: string,
): Promise<({ id: string } & ConnectionCredential) | null> {
  const rows = await selectActiveConnections(db, accountId)
    .orderBy(stripeConnections.connectedAt)
    .limit(1);
  return rows[0] ?? null;
}

/** Three answers with three different responses; never collapse them into a nullable id. */
export type LiveAttachment =
  | { status: "unattached" }
  | { status: "held_by_caller"; accountId: string }
  | { status: "held_elsewhere" };

/**
 * Searches the WHOLE table; `heldAccountIds` only decides how the answer is reported. LIVE ONLY, matching
 * `stripe_connections_live_stripe_account_uq`: a disconnected history row must not refuse a reconnect.
 * `grantOnly` counts only a Connect connection, for the callers deciding whether the Connect grant is still in
 * use: a Stripe App install on the same Stripe account does not use it.
 */
export async function findLiveAttachment(
  db: Db,
  stripeUserId: string,
  heldAccountIds: string[],
  { grantOnly = false }: { grantOnly?: boolean } = {},
): Promise<LiveAttachment> {
  const rows = await db
    .select({ accountId: stripeConnections.accountId })
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.stripeUserId, stripeUserId),
        isNull(stripeConnections.disconnectedAt),
        grantOnly ? eq(stripeConnections.kind, "oauth") : undefined,
      ),
    )
    .limit(1);

  const accountId = rows[0]?.accountId;
  if (!accountId) return { status: "unattached" };
  return heldAccountIds.includes(accountId)
    ? { status: "held_by_caller", accountId }
    : { status: "held_elsewhere" };
}

/** A write refused by a live-attachment index: between the check and the write, the Stripe account went live on some
 *  Foxhound account (the first two), or this Foxhound account took another live Stripe account. */
export function isLiveAttachmentConflict(err: unknown): boolean {
  return (
    isConstraintOn(err, "stripe_connections.stripe_user_id") ||
    isConstraintOn(err, "stripe_connections.stripe_user_id, stripe_connections.livemode") ||
    isConstraintOn(err, "stripe_connections.account_id")
  );
}
