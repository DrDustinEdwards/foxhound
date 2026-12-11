import { eq } from "drizzle-orm";

import type { Db } from "~/db";
import { session as sessionTable } from "~/db";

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
