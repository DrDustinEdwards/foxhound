// Removing one test account, which each test-mode or sandbox install makes (link.server.ts). It is scrubbed as account
// deletion scrubs it, and the person keeps their sign-in and other accounts. A Stripe App install has no Connect grant
// to revoke, so nothing is called at Stripe: the app stays installed there until the merchant uninstalls it.

import { and, desc, eq, exists, isNull, ne, not, or, sql, type SQL } from "drizzle-orm";

import {
  type Db,
  accountMembers,
  accounts,
  adminAuditLog,
  billingInvoices,
  billingLineItems,
  getDb,
  stripeAppUsers,
  stripeConnections,
} from "~/db";
import { clearAccountEvidenceFiles } from "~/lib/disputes/evidence-retention.server";
import { leaveTools } from "~/lib/integrations/oauth.server";
import { toolsOf } from "~/lib/integrations/store.server";
import { executeMoneyWrite } from "~/lib/money/execute";

import { findActiveMembership } from "./account";
import { buildAccountScrubStatements } from "./account-scrub.server";
import { isOwner, MEMBER_ROLE, MEMBER_STATUS } from "./roles";

const REMOVE_TEST_ACCOUNT_AUDIT_ACTION = "user_removed_test_account";

/**
 * Whether this is an account a test install made and nothing else ever touched live: billing exempt, not already
 * deleted, at least one Stripe connection and every one a test-mode app install, and never invoiced or billed. An
 * admin's exemption of a live account does not qualify, as its connections are live.
 */
function removableTestAccountWhere(db: Db, accountId: string): SQL {
  const has = (
    table: typeof stripeConnections | typeof billingLineItems | typeof billingInvoices,
    where?: SQL,
  ) =>
    exists(
      db
        .select({ one: sql`1` })
        .from(table)
        .where(and(eq(table.accountId, accountId), where)),
    );
  return and(
    eq(accounts.id, accountId),
    eq(accounts.billingExempt, true),
    isNull(accounts.deletedAt),
    has(stripeConnections),
    not(
      has(
        stripeConnections,
        or(eq(stripeConnections.livemode, true), ne(stripeConnections.kind, "app")),
      ),
    ),
    not(has(billingLineItems)),
    not(has(billingInvoices)),
  ) as SQL;
}

export async function isRemovableTestAccount(db: Db, accountId: string): Promise<boolean> {
  const rows = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(removableTestAccountWhere(db, accountId))
    .limit(1);
  return rows.length > 0;
}

interface RemovableTestAccountDetails {
  stripeAccountId: string;
  connected: boolean;
  createdAt: Date | null;
}

/** What the removal question names, so an account is told apart from others of the same name: its newest Stripe
 *  connection's account id, whether that connection is still connected, and when the account was made. Null when the
 *  account is not a removable test account. */
export async function removableTestAccountDetails(
  db: Db,
  accountId: string,
): Promise<RemovableTestAccountDetails | null> {
  if (!(await isRemovableTestAccount(db, accountId))) return null;
  const [row] = await db
    .select({
      stripeAccountId: stripeConnections.stripeUserId,
      disconnectedAt: stripeConnections.disconnectedAt,
      createdAt: accounts.createdAt,
    })
    .from(stripeConnections)
    .innerJoin(accounts, eq(accounts.id, stripeConnections.accountId))
    .where(eq(stripeConnections.accountId, accountId))
    .orderBy(desc(stripeConnections.connectedAt))
    .limit(1);
  if (!row) return null;
  return {
    stripeAccountId: row.stripeAccountId,
    connected: row.disconnectedAt === null,
    createdAt: row.createdAt,
  };
}

/** True while `userId` actively owns `accountId` and it is still a removable test account, as SQL the write re-checks. */
function stillRemovableBy(db: Db, userId: string, accountId: string): SQL {
  return and(
    exists(
      db
        .select({ one: sql`1` })
        .from(accounts)
        .where(removableTestAccountWhere(db, accountId)),
    ),
    exists(
      db
        .select({ one: sql`1` })
        .from(accountMembers)
        .where(
          and(
            eq(accountMembers.accountId, accountId),
            eq(accountMembers.userId, userId),
            eq(accountMembers.status, MEMBER_STATUS.ACTIVE),
            eq(accountMembers.role, MEMBER_ROLE.OWNER),
          ),
        ),
    ),
  ) as SQL;
}

/** Whether `userId` is the person who removed `accountId`, from the removal's audit row. */
async function removedBy(db: Db, userId: string, accountId: string): Promise<boolean> {
  const rows = await db
    .select({ id: adminAuditLog.id })
    .from(adminAuditLog)
    .where(
      and(
        eq(adminAuditLog.action, REMOVE_TEST_ACCOUNT_AUDIT_ACTION),
        eq(adminAuditLog.targetUserId, userId),
        sql`json_extract(${adminAuditLog.metadata}, '$.account_id') = ${accountId}`,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

type RemoveTestAccountResult =
  | { status: "removed" | "already_removed" }
  | { status: "not_owner" | "not_test" };

/**
 * Remove `accountId` for `userId`, who must actively own it, when it is a removable test account: one money write of
 * the audit row, the scrub and the account's Stripe App sign-ins. The audit row's action is NULL, which its NOT NULL
 * refuses and rolls the batch back, unless the person still owns a removable test account at commit.
 */
export async function removeTestAccount(
  env: Env,
  input: { userId: string; email: string; accountId: string; now: Date },
): Promise<RemoveTestAccountResult> {
  const { userId, email, accountId, now } = input;
  const db = getDb(env);
  const [account] = await db
    .select({ deletedAt: accounts.deletedAt })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  if (account?.deletedAt && (await removedBy(db, userId, accountId)))
    return { status: "already_removed" };
  const membership = await findActiveMembership(db, userId, accountId);
  if (!isOwner(membership)) return { status: "not_owner" };
  if (!(await isRemovableTestAccount(db, accountId))) return { status: "not_test" };

  const tools = await toolsOf(db, [accountId]);
  try {
    await executeMoneyWrite(env, {
      accountId,
      idempotencyKey: `remove-test-account:${accountId}`,
      build: (tx) => [
        tx.insert(adminAuditLog).values({
          id: crypto.randomUUID(),
          actorEmail: email,
          action: sql<string>`CASE WHEN ${stillRemovableBy(tx, userId, accountId)} THEN ${REMOVE_TEST_ACCOUNT_AUDIT_ACTION} END`,
          targetUserId: userId,
          metadata: { account_id: accountId },
          createdAt: now,
        }),
        tx.delete(stripeAppUsers).where(eq(stripeAppUsers.accountId, accountId)),
        ...buildAccountScrubStatements(tx, accountId, now),
      ],
    });
  } catch (err) {
    // Refused at commit because the account stopped qualifying: report that, as the check above would have.
    if (!isOwner(await findActiveMembership(db, userId, accountId))) {
      return { status: "not_owner" };
    }
    if (!(await isRemovableTestAccount(db, accountId))) return { status: "not_test" };
    throw err;
  }

  await clearAccountEvidenceFiles(env, accountId);
  await leaveTools(env, db, tools);
  return { status: "removed" };
}
