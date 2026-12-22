import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";

import { stripeConnections } from "~/db";
import type { Db } from "~/db";
import { isConstraintOn } from "~/lib/money/serializer";
import type { ConnectionCredential } from "~/lib/stripe/connection-client";

// Where a Stripe account is attached, asked once for the whole repo.

/** account_id = :accountId AND disconnected_at IS NULL: the account's live
 *  connections. The one spelling of "active connection" for an account. */
export function activeConnectionWhere(accountId: string): SQL {
  // and() of defined conditions is always defined, here and below.
  return and(
    eq(stripeConnections.accountId, accountId),
    isNull(stripeConnections.disconnectedAt),
  ) as SQL;
}

/** stripe_user_id = :stripeUserId AND livemode = :livemode AND disconnected_at IS NULL: the one live connection a
 *  Stripe account has in a mode, whichever Foxhound account holds it. */
export function activeStripeAccountWhere(stripeUserId: string, livemode: boolean): SQL {
  return and(
    eq(stripeConnections.stripeUserId, stripeUserId),
    eq(stripeConnections.livemode, livemode),
    isNull(stripeConnections.disconnectedAt),
  ) as SQL;
}

/** What a disconnect writes on a connection row. A Stripe App install's sealed tokens go with it: Foxhound cannot
 *  uninstall the app at Stripe, so they would stay usable; a reinstall writes new ones. A Connect token stays, because
 *  its grant is revoked at Stripe instead (deauthorize-retry.server.ts). */
export function disconnectedColumns(now: Date) {
  return {
    disconnectedAt: now,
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

/** The account's live primary connection: activeConnectionWhere plus
 *  is_primary, the row sender settings and brand voice are read from.
 *  `accountId` may be an outer query's column, for a correlated subquery. */
export function activePrimaryConnectionWhere(accountId: string | AnySQLiteColumn): SQL {
  return and(
    eq(stripeConnections.accountId, accountId),
    eq(stripeConnections.isPrimary, true),
    isNull(stripeConnections.disconnectedAt),
  ) as SQL;
}

/** One column of the live primary connection of the account in `accountId` (an
 *  outer query's column), as a scalar subquery: null when there is none. */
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

/** The name a merchant's customers see mail from: the sender name the merchant set, else the
 *  account's name (typed at sign-up, or the Stripe business name). Never "Support" while the
 *  account has a name, so a customer can tell whose payment the mail is about. */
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

/** The columns stripeForConnection needs, for a select: spread it, or nest it under a key. */
export const connectionCredentialColumns = {
  kind: stripeConnections.kind,
  stripeUserId: stripeConnections.stripeUserId,
  stripeAccessToken: stripeConnections.stripeAccessToken,
  livemode: stripeConnections.livemode,
};

function selectActiveConnections(db: Db, accountId: string) {
  return db
    .select({ id: stripeConnections.id, ...connectionCredentialColumns })
    .from(stripeConnections)
    .where(activeConnectionWhere(accountId));
}

/** Every live connection of the account, with what reaching it takes. */
export function listActiveConnections(
  db: Db,
  accountId: string,
): Promise<({ id: string } & ConnectionCredential)[]> {
  return selectActiveConnections(db, accountId);
}

/** The account's Stripe connection to read from: the earliest-connected still-active one. */
export async function findActiveConnection(
  db: Db,
  accountId: string,
): Promise<({ id: string } & ConnectionCredential) | null> {
  const rows = await selectActiveConnections(db, accountId)
    .orderBy(stripeConnections.connectedAt)
    .limit(1);
  return rows[0] ?? null;
}

/**
 * A DISCRIMINATED OUTCOME, never a bare id or null: "nobody holds it", "the caller holds it here"
 * and "somebody else holds it" are three different answers with three different responses, and
 * collapsing the last two into a nullable id is what makes call sites easy to get wrong.
 */
export type LiveAttachment =
  | { status: "unattached" }
  | { status: "held_by_caller"; accountId: string }
  | { status: "held_elsewhere" };

/**
 * Where a Stripe account is LIVE right now, from the WHOLE table. `heldAccountIds` decides only how
 * the answer is REPORTED, never what is searched. LIVE ONLY, matching the index that backs this. A
 * disconnected row is a history row: it must not refuse a reconnect, exactly as it does not violate
 * `stripe_connections_live_stripe_account_uq`.
 */
export async function findLiveAttachment(
  db: Db,
  stripeUserId: string,
  heldAccountIds: string[],
): Promise<LiveAttachment> {
  const rows = await db
    .select({ accountId: stripeConnections.accountId })
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.stripeUserId, stripeUserId),
        isNull(stripeConnections.disconnectedAt),
      ),
    )
    .limit(1);

  const accountId = rows[0]?.accountId;
  if (!accountId) return { status: "unattached" };
  return heldAccountIds.includes(accountId)
    ? { status: "held_by_caller", accountId }
    : { status: "held_elsewhere" };
}

/** A write refused by either live-attachment index (the account-wide one, or the per-mode one that replaces it):
 *  the Stripe account went live on some Foxhound account between the check and the write. */
export function isLiveAttachmentConflict(err: unknown): boolean {
  return (
    isConstraintOn(err, "stripe_connections.stripe_user_id") ||
    isConstraintOn(err, "stripe_connections.stripe_user_id, stripe_connections.livemode")
  );
}
