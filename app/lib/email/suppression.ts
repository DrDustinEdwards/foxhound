import {
  type AnyColumn,
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import { accounts, type Db, emailOptOuts, emailSuppressions, getDb, stripeConnections } from "~/db";

import type { UnsubscribeTokenPayload } from "./unsubscribe-token";

// Who may not be written to. Two records: email_suppressions, one row per address, stops EVERY account (a hard bounce or
// a spam complaint, written by ./events); email_opt_outs, one row per address and account, stops the one the person
// unsubscribed from. SendGates (./dispatch) reads both before every send, and the dispute reminder's query through
// addressBlocked.

/** The reason of an email_suppressions row that is an opt-out, from before email_opt_outs. */
const UNSUBSCRIBE_REASON = "unsubscribe";

/** The account an email_suppressions row speaks for: null means all of them. */
export const suppressionAccount = sql<string | null>`case
  when ${emailSuppressions.reason} = ${UNSUBSCRIBE_REASON} then ${emailSuppressions.accountId}
end`;

/** Whether an email_suppressions row is a person's opt-out rather than an address no mail reaches. */
export const isOptOutRow = eq(emailSuppressions.reason, UNSUBSCRIBE_REASON);

/**
 * The accounts whose opt-outs bind `accountId`: itself, and any other account the same Stripe account was linked to. To
 * the person who unsubscribed they are one merchant.
 */
export function accountsOfSameMerchant(db: Db, accountId: AnyColumn) {
  const other = alias(stripeConnections, "same_merchant");
  return db
    .select({ id: other.accountId })
    .from(stripeConnections)
    .innerJoin(other, eq(other.stripeUserId, stripeConnections.stripeUserId))
    .where(eq(stripeConnections.accountId, accountId));
}

/** In SQL, for a query over accounts: no mail from this row's account may go to `email`. Both tables store addresses
 *  lowercase, so they are compared as they are, through their index. */
export function addressBlocked(db: Db, email: AnyColumn, accountId: AnyColumn): SQL {
  const address = sql`lower(${email})`;
  return or(
    exists(
      db
        .select({ one: sql`1` })
        .from(emailSuppressions)
        .where(
          and(
            eq(emailSuppressions.email, address),
            isNotNull(emailSuppressions.suppressedAt),
            sql`coalesce(${suppressionAccount}, ${accountId}) = ${accountId}`,
          ),
        ),
    ),
    exists(
      db
        .select({ one: sql`1` })
        .from(emailOptOuts)
        .where(
          and(
            eq(emailOptOuts.email, address),
            or(
              eq(emailOptOuts.accountId, accountId),
              inArray(emailOptOuts.accountId, accountsOfSameMerchant(db, accountId)),
            ),
          ),
        ),
    ),
  )!;
}

export type UnsubscribeOutcome = "unsubscribed" | "already";

/** Record a one-click unsubscribe (/u/:token) from the token's account, and say whether this visit was the first. */
export async function recordUnsubscribe(
  env: Env,
  payload: UnsubscribeTokenPayload,
): Promise<UnsubscribeOutcome> {
  const written = await getDb(env)
    .insert(emailOptOuts)
    .values({
      accountId: payload.accountId,
      email: payload.email.trim().toLowerCase(),
      optedOutAt: new Date(),
    })
    .onConflictDoNothing()
    .returning({ id: emailOptOuts.id });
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
