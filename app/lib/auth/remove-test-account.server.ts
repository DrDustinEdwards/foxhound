// Removing one test account. Each test-mode or sandbox install of the Stripe App makes its own billing-exempt account
// (app/lib/stripe-app/link.server.ts), and old ones fill the account switcher. Its owner may remove one: the account
// is scrubbed as account deletion scrubs it, its memberships go, and the person keeps their sign-in and every other
// account. A Stripe App install has no Connect grant to revoke (deauthorize-retry.server.ts), so nothing is called at
// Stripe: the app stays installed in that Stripe account until the merchant uninstalls it there.

import { and, eq, exists, isNull, ne, not, or, sql, type SQL } from "drizzle-orm";
import { logEvent } from "@dustinedwards/site-runtime/log";

import {
  type Db,
  accounts,
  billingInvoices,
  billingLineItems,
  getDb,
  stripeAppUsers,
  stripeConnections,
} from "~/db";
import { buildAdminAuditLogInsert } from "~/lib/admin/audit.server";
import { deleteAccountEvidenceFiles } from "~/lib/disputes/evidence-retention.server";
import { executeMoneyWrite } from "~/lib/money/execute";

import { findActiveMembership } from "./account";
import { buildAccountScrubStatements } from "./account-scrub.server";
import { MEMBER_ROLE } from "./roles";

const REMOVE_TEST_ACCOUNT_AUDIT_ACTION = "user_removed_test_account";

/**
 * Whether this is an account a test install made and nothing else ever touched live: billing exempt, not already
 * deleted, at least one Stripe connection and every one a test-mode app install, and never invoiced or billed. An
 * admin's exemption of a live account does not qualify, as its connections are live.
 */
export async function isRemovableTestAccount(db: Db, accountId: string): Promise<boolean> {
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
  const rows = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(
      and(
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
      ),
    )
    .limit(1);
  return rows.length > 0;
}

type RemoveTestAccountResult = { status: "removed" } | { status: "not_owner" | "not_test" };

/**
 * Remove `accountId` for `userId`, who must actively own it, when it is a removable test account. One money write
 * for the account, so it serializes with the account's other money writes: the audit row, the per-account scrub
 * (which ends with every membership) and the Stripe App sign-ins linked to it. The evidence files go after, best
 * effort, as on account deletion.
 */
export async function removeTestAccount(
  env: Env,
  input: { userId: string; email: string; accountId: string; now: Date },
): Promise<RemoveTestAccountResult> {
  const { userId, email, accountId, now } = input;
  const db = getDb(env);
  const membership = await findActiveMembership(db, userId, accountId);
  if (membership?.role !== MEMBER_ROLE.OWNER) return { status: "not_owner" };
  if (!(await isRemovableTestAccount(db, accountId))) return { status: "not_test" };

  await executeMoneyWrite(env, {
    accountId,
    idempotencyKey: `remove-test-account:${accountId}`,
    build: (tx) => [
      buildAdminAuditLogInsert(tx, {
        actorEmail: email,
        action: REMOVE_TEST_ACCOUNT_AUDIT_ACTION,
        targetUserId: userId,
        metadata: { account_id: accountId },
      }).statement,
      tx.delete(stripeAppUsers).where(eq(stripeAppUsers.accountId, accountId)),
      ...buildAccountScrubStatements(tx, accountId, now),
    ],
  });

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
