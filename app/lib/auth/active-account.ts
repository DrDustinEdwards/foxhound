import { and, desc, eq } from "drizzle-orm";

import type { Db } from "~/db";
import { accountMembers, session as sessionTable, stripeAppUsers } from "~/db";

import { MEMBER_STATUS } from "./roles";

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
 * The account this person last linked a Stripe account to from the Stripe app, while they still belong to it. A new
 * sign-in starts there, so someone who linked a test install (which makes an account of its own) and signs in again
 * lands on it, not on an earlier, empty account.
 */
async function lastLinkedAccountId(db: Db, userId: string): Promise<string | null> {
  const [row] = await db
    .select({ accountId: stripeAppUsers.accountId })
    .from(stripeAppUsers)
    .innerJoin(
      accountMembers,
      and(
        eq(accountMembers.accountId, stripeAppUsers.accountId),
        eq(accountMembers.userId, userId),
        eq(accountMembers.status, MEMBER_STATUS.ACTIVE),
      ),
    )
    .where(eq(stripeAppUsers.userId, userId))
    .orderBy(desc(stripeAppUsers.createdAt))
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

/**
 * Where to send the caller after a switch: the referer's path when the referer
 * is on THIS origin, otherwise "/".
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
  return `${target.pathname}${target.search}${target.hash}`;
}
