import { and, eq } from "drizzle-orm";

import { accounts, getDb, emailSuppressions } from "~/db";

import { buildSuppressionInsert } from "./events";
import type { UnsubscribeTokenPayload } from "./unsubscribe-token";

// Suppression is read by SendGates in ./dispatch; these writers serve the unsubscribe route.

// Distinct from the bounce and complaint reasons so audits can tell an opt-out apart.
export const UNSUBSCRIBE_REASON = "unsubscribe";

export type UnsubscribeOutcome = "unsubscribed" | "already";

/**
 * Record a one-click unsubscribe (/u/:token) as a suppression row for the token's account, and say
 * whether this visit suppressed the address; an already-suppressed address returns "already".
 */
export async function recordUnsubscribe(
  env: Env,
  payload: UnsubscribeTokenPayload,
  token: string,
): Promise<UnsubscribeOutcome> {
  const written = await buildSuppressionInsert(getDb(env), {
    email: payload.email,
    token,
    reason: UNSUBSCRIBE_REASON,
    accountId: payload.accountId,
    now: new Date(),
  }).returning({ id: emailSuppressions.id });
  return written.length > 0 ? "unsubscribed" : "already";
}

/** "changed": the account no longer sends its digest to this address, so nothing was switched off. */
export type DigestUnsubscribeOutcome = UnsubscribeOutcome | "changed";

/**
 * Record a digest unsubscribe: switch off the weekly digest for the token's account while it still sends
 * to the token's address. No suppression row; other mail to the address is unaffected. One conditional
 * UPDATE; when it matches nothing, a read says "already" (toggle off) or "changed" (address differs).
 */
export async function recordDigestUnsubscribe(
  env: Env,
  payload: UnsubscribeTokenPayload,
): Promise<DigestUnsubscribeOutcome> {
  const db = getDb(env);
  const match = and(
    eq(accounts.id, payload.accountId),
    eq(accounts.notificationEmail, payload.email),
  );
  const switched = await db
    .update(accounts)
    .set({ digestEnabled: false })
    .where(and(match, eq(accounts.digestEnabled, true)))
    .returning({ id: accounts.id });
  if (switched.length > 0) return "unsubscribed";
  const still = await db.select({ id: accounts.id }).from(accounts).where(match).limit(1);
  return still.length > 0 ? "already" : "changed";
}
