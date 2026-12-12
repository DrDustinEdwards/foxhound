// Removing one test account. Each test-mode or sandbox install of the Stripe App makes its own billing-exempt account
// (app/lib/stripe-app/link.server.ts), and old ones fill the account switcher. Its owner may remove one: the account
// is scrubbed as account deletion scrubs it, its memberships go, and the person keeps their sign-in and every other
// account. A Stripe App install has no Connect grant to revoke (deauthorize-retry.server.ts), so nothing is called at
// Stripe: the app stays installed in that Stripe account until the merchant uninstalls it there.

import { and, desc, eq, exists, isNull, ne, not, or, sql, type SQL } from "drizzle-orm";
import { logEvent } from "@dustinedwards/site-runtime/log";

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
import { deleteAccountEvidenceFiles } from "~/lib/disputes/evidence-retention.server";
import { executeMoneyWrite } from "~/lib/money/execute";

import { findActiveMembership } from "./account";
import { buildAccountScrubStatements } from "./account-scrub.server";
import { MEMBER_ROLE, MEMBER_STATUS } from "./roles";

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

export interface RemovableTestAccountDetails {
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
 * Remove `accountId` for `userId`, who must actively own it, when it is a removable test account. One money write
 * for the account, so it serializes with the account's other money writes: the audit row, the per-account scrub
 * (which ends with every membership) and the Stripe App sign-ins linked to it. The batch opens with the audit row,
 * whose action is NULL (refused by its NOT NULL, rolling the whole batch back) unless the person still owns a removable
 * test account at commit, so nothing that changed between the check and the write is removed. The evidence files go
 * after, best effort, as on account deletion. A second submit of a removal that already ran answers already_removed.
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
  if (membership?.role !== MEMBER_ROLE.OWNER) return { status: "not_owner" };
  if (!(await isRemovableTestAccount(db, accountId))) return { status: "not_test" };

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
    if ((await findActiveMembership(db, userId, accountId))?.role !== MEMBER_ROLE.OWNER) {
      return { status: "not_owner" };
    }
    if (!(await isRemovableTestAccount(db, accountId))) return { status: "not_test" };
    throw err;
  }

  if (env.EVIDENCE) {
    try {
      await deleteAccountEvidenceFiles(env.EVIDENCE, accountId);
    } catch (err) {
      logEvent(
        "account_evidence_files_delete_failed",
        { accountId, error: err },
        { level: "error" },
      );
    }
  }
  return { status: "removed" };
}
