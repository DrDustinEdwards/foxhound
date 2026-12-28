import { and, desc, eq, isNull } from "drizzle-orm";

import type { Db } from "~/db";
import { accountMembers, session as sessionTable, stripeConnections } from "~/db";

import { MEMBER_ROLE, MEMBER_STATUS } from "./roles";

/**
 * Point ONE session row at an account. Not a money write (it gates no billing,
 * claims no webhook and links no Stripe account), so not through the money DO.
 */
export async function setSessionActiveAccount(
  db: Db,
  sessionId: string,
  accountId: string,
): Promise<void> {
  await db
    .update(sessionTable)
    .set({ activeAccountId: accountId })
    .where(eq(sessionTable.id, sessionId));
}

/**
 * The account this person owns whose Stripe account was connected last. A new sign-in starts there, so someone who
 * connected a test install (which makes an account of its own) and signs in again lands on it, not on an earlier,
 * empty account.
 */
async function lastLinkedAccountId(db: Db, userId: string): Promise<string | null> {
  const [row] = await db
    .select({ accountId: stripeConnections.accountId })
    .from(stripeConnections)
    .innerJoin(
      accountMembers,
      and(
        eq(accountMembers.accountId, stripeConnections.accountId),
        eq(accountMembers.userId, userId),
        eq(accountMembers.role, MEMBER_ROLE.OWNER),
        eq(accountMembers.status, MEMBER_STATUS.ACTIVE),
      ),
    )
    .where(isNull(stripeConnections.disconnectedAt))
    .orderBy(desc(stripeConnections.connectedAt))
    .limit(1);
  return row?.accountId ?? null;
}

/** Better Auth's session hooks: a new sign-in's session starts on the account the person last linked
 *  (lastLinkedAccountId); with none it has no marker, and the earliest membership is the active one. */
export function signInSessionHooks(db: Db) {
  return {
    create: {
      before: async (row: { userId: string }) => {
        const accountId = await lastLinkedAccountId(db, row.userId);
        return accountId ? { data: { ...row, activeAccountId: accountId } } : undefined;
      },
    },
  };
}

/** The list behind each page about one record, by the record page's parent path. */
const RECORD_LISTS: Readonly<Record<string, string>> = {
  "/audit/results": "/audit/dashboard",
  "/billing/invoices": "/billing",
  "/disputes": "/disputes/dashboard",
  "/intelligence/customers": "/intelligence/customers",
  "/recovery/payments": "/recovery/payments",
};

/**
 * Where to send the caller after a switch: the referer's path when the referer
 * is on THIS origin, otherwise "/". A page about one record gives its list,
 * because the other account does not have that record.
 *
 * An attacker-controlled Referer must not become a redirect target. Only
 * pathname, search and hash survive, so a same-origin referer cannot smuggle a
 * host either.
 */
export function safeReturnPath(referer: string | null, requestUrl: string): string {
  if (!referer) return "/";
  let target: URL;
  let self: URL;
  try {
    target = new URL(referer);
    self = new URL(requestUrl);
  } catch {
    return "/";
  }
  if (target.origin !== self.origin) return "/";
  // Never bounce straight back into the switch endpoint itself.
  if (target.pathname === self.pathname) return "/";
  const list = RECORD_LISTS[target.pathname.slice(0, target.pathname.lastIndexOf("/"))];
  if (list && list !== target.pathname) return list;
  return `${target.pathname}${target.search}${target.hash}`;
}
