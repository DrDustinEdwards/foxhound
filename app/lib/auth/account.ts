import { and, asc, eq, inArray, isNull, notExists, sql, type SQL } from "drizzle-orm";
import {
  type Db,
  accountFirstCreations,
  accountMembers,
  accounts,
  apiKeys,
  getDb,
  oauthGrants,
  stripeConnections,
  user,
} from "~/db";
import { PAUSE_REASON_BRAKE } from "~/lib/admin/brake";
import { executeMoneyWrite } from "~/lib/money/execute";
import { isUniqueConstraintError } from "~/lib/money/serializer";
import { isOwner, MEMBER_ROLE, MEMBER_STATUS } from "./roles";

// Better Auth users and their business accounts. Invites are invites.ts.

export interface Membership {
  memberId: string;
  accountId: string;
  accountName: string | null;
  role: string;
  /** The account's stored theme (accounts.theme), read in the same join so a page needs no extra trip for it. */
  theme: string | null;
}

function activeMemberships(db: Db, userId: string, ...conditions: SQL[]) {
  return db
    .select({
      memberId: accountMembers.id,
      accountId: accountMembers.accountId,
      accountName: accounts.name,
      role: accountMembers.role,
      theme: accounts.theme,
    })
    .from(accountMembers)
    .innerJoin(accounts, eq(accountMembers.accountId, accounts.id))
    .where(
      and(
        eq(accountMembers.userId, userId),
        eq(accountMembers.status, MEMBER_STATUS.ACTIVE),
        ...conditions,
      ),
    );
}

/** Every account the user actively belongs to, earliest first. */
export async function listMemberships(db: Db, userId: string): Promise<Membership[]> {
  return activeMemberships(db, userId).orderBy(accountMembers.createdAt, accountMembers.id);
}

/**
 * The membership this request should act as: the marked one when the marker
 * names an account the user ACTIVELY holds, the earliest membership otherwise.
 */
export async function resolveActiveMembership(
  db: Db,
  userId: string,
  activeAccountId: string | null,
): Promise<Membership | null> {
  return resolveActiveMembershipFrom(await listMemberships(db, userId), activeAccountId);
}

/** The same resolution over a membership list the caller already has. Pure. */
export function resolveActiveMembershipFrom(
  memberships: Membership[],
  activeAccountId: string | null,
): Membership | null {
  const marked = activeAccountId
    ? memberships.find((m) => m.accountId === activeAccountId)
    : undefined;
  return marked ?? memberships[0] ?? null;
}

/** The user's earliest membership, ignoring the active-account marker. */
export async function resolveMembership(db: Db, userId: string): Promise<Membership | null> {
  return resolveActiveMembership(db, userId, null);
}

/** The row that makes `userId` the active owner of `accountId`. */
export function ownerMembership(accountId: string, userId: string, now: Date) {
  return {
    id: crypto.randomUUID(),
    accountId,
    userId,
    role: MEMBER_ROLE.OWNER,
    status: MEMBER_STATUS.ACTIVE,
    createdAt: now,
  };
}

/** A new account is born held while the brake holds any account, so one made mid-brake is stopped and a release resumes it with the rest. */
export const bornUnderBrake = {
  processingPaused: sql<boolean>`exists (select 1 from ${accounts} where ${accounts.processingPaused} = 1 and ${accounts.pauseReason} = ${PAUSE_REASON_BRAKE})`,
  pauseReason: sql<
    string | null
  >`(select ${PAUSE_REASON_BRAKE} where exists (select 1 from ${accounts} where ${accounts.processingPaused} = 1 and ${accounts.pauseReason} = ${PAUSE_REASON_BRAKE}))`,
};

/** A new account's row. Foxhound's alerts go to its owner's sign-in address until they change it. */
function newAccount(id: string, ownerId: string, name: string, now: Date) {
  return {
    id,
    name,
    createdAt: now,
    ...bornUnderBrake,
    notificationEmail: sql`(select ${user.email} from ${user} where ${user.id} = ${ownerId})`,
  };
}

type CreateAccountResult =
  | { ok: true; accountId: string }
  | { ok: false; reason: "already_member" };

/**
 * Create a fresh account owned by the user, atomically. It goes through the money-write Durable Object
 * partitioned by the USER, so two racing connect submits queue and the loser returns the winner's account.
 */
export async function createAccountForUser(
  env: Env,
  db: Db,
  userId: string,
  name: string,
): Promise<CreateAccountResult> {
  const accountId = crypto.randomUUID();
  const now = new Date();
  try {
    const { applied } = await executeMoneyWrite(env, {
      // Partitioned by the USER, not by the account: the account does not exist
      // yet, and the two racing submits mint two different ids, so keying on
      // either would put them in two Durable Objects and serialize nothing.
      accountId: firstConnectPartition(userId),
      // THE SAME KEY FOR BOTH RACERS: the first commit applies, the second is a
      // re-delivery and no-ops, so the loser's account row is never written.
      idempotencyKey: `connect:first:${userId}`,
      build: (tx) => [
        tx.insert(accounts).values(newAccount(accountId, userId, name, now)),
        tx.insert(accountMembers).values(ownerMembership(accountId, userId, now)),
        // One first account per person: a retry finds the winner's account here.
        tx.insert(accountFirstCreations).values({ userId, accountId, createdAt: now }),
      ],
    });

    if (!applied) {
      // Lost the race, or a retry of a write that landed. The winner's account
      // is committed by now (the DO runs these in order), so report THEIR id,
      // never the one minted above, which was not written.
      const first = await db
        .select({ accountId: accountFirstCreations.accountId })
        .from(accountFirstCreations)
        .where(eq(accountFirstCreations.userId, userId))
        .limit(1);
      if (first[0]) return { ok: true, accountId: first[0].accountId };
      const existing = await listMemberships(db, userId);
      const won = existing[0];
      return won ? { ok: true, accountId: won.accountId } : { ok: false, reason: "already_member" };
    }
  } catch (err) {
    // The backstop the database can still provide: a second ACTIVE membership
    // on the SAME account, which `account_members_user_account_active_uq`
    // refuses.
    if (isUniqueConstraintError(err)) {
      return { ok: false, reason: "already_member" };
    }
    throw err;
  }
  return { ok: true, accountId };
}

/**
 * Another account for a person who already has one ("+ Add a business"), owned by them, as one atomic batch keyed on
 * the new account's id. Its Stripe account is connected after, from /connect, through the Stripe App install.
 */
export async function createAdditionalAccount(
  env: Env,
  userId: string,
  name: string,
): Promise<string> {
  const db = getDb(env);
  // Someone who came Back from Stripe and pressed Connect again gets the business they just made, not a second one.
  const [made] = await activeMemberships(
    db,
    userId,
    eq(accountMembers.role, MEMBER_ROLE.OWNER),
    eq(accounts.name, name),
    isNull(accounts.cancelledAt),
    notExists(
      db
        .select({ id: stripeConnections.id })
        .from(stripeConnections)
        .where(eq(stripeConnections.accountId, accounts.id)),
    ),
  ).limit(1);
  if (made) return made.accountId;
  const accountId = crypto.randomUUID();
  const now = new Date();
  await executeMoneyWrite(env, {
    accountId,
    idempotencyKey: `add-account:${accountId}`,
    build: (tx) => [
      tx.insert(accounts).values(newAccount(accountId, userId, name, now)),
      tx.insert(accountMembers).values(ownerMembership(accountId, userId, now)),
    ],
  });
  return accountId;
}

/**
 * The money-write partition for the one write that has no account to key on,
 * namespaced so it never collides with an account id (a UUID has no colon).
 */
function firstConnectPartition(userId: string): string {
  return `user:${userId}`;
}

export async function findActiveMembership(
  db: Db,
  userId: string,
  accountId: string,
): Promise<Membership | null> {
  const rows = await activeMemberships(db, userId, eq(accountMembers.accountId, accountId)).limit(
    1,
  );
  return rows[0] ?? null;
}

export async function isCanceled(db: Db, accountId: string): Promise<boolean> {
  const [row] = await db
    .select({ cancelledAt: accounts.cancelledAt })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  return Boolean(row?.cancelledAt);
}

export async function listAccountMembers(db: Db, accountId: string) {
  return db
    .select({
      id: accountMembers.id,
      userId: accountMembers.userId,
      userName: user.name,
      userEmail: user.email,
      invitedEmail: accountMembers.invitedEmail,
      role: accountMembers.role,
      status: accountMembers.status,
    })
    .from(accountMembers)
    .leftJoin(user, eq(accountMembers.userId, user.id))
    .where(eq(accountMembers.accountId, accountId))
    .orderBy(
      asc(isNull(accountMembers.createdAt)),
      asc(accountMembers.createdAt),
      asc(accountMembers.id),
    );
}

type RemoveMemberResult = { ok: true } | { ok: false; reason: "not_found" | "is_owner" };

/**
 * Remove one member from an account. A plain write, not a money write: it
 * changes who may sign in, never an outcome, a fee or a webhook claim.
 */
export async function removeMember(
  db: Db,
  accountId: string,
  memberId: string,
): Promise<RemoveMemberResult> {
  const rows = await db
    .select({
      id: accountMembers.id,
      role: accountMembers.role,
      userId: accountMembers.userId,
    })
    .from(accountMembers)
    .where(and(eq(accountMembers.id, memberId), eq(accountMembers.accountId, accountId)))
    .limit(1);

  const target = rows[0];
  if (!target) return { ok: false, reason: "not_found" };
  if (isOwner(target)) return { ok: false, reason: "is_owner" };

  // A pending invite has no person yet, so nothing of theirs to end.
  if (!target.userId) {
    await db.delete(accountMembers).where(eq(accountMembers.id, memberId));
    return { ok: true };
  }

  // THE AGENTS THEY CONNECTED LEAVE WITH THEM: in the same batch, each OAuth grant's API key
  // (found through the grant, so revoked first) and then the grant.
  const now = new Date();
  const theirGrants = and(
    eq(oauthGrants.userId, target.userId),
    eq(oauthGrants.accountId, accountId),
  );
  await db.batch([
    db
      .update(apiKeys)
      .set({ revokedAt: now })
      .where(
        and(
          inArray(
            apiKeys.id,
            db.select({ id: oauthGrants.apiKeyId }).from(oauthGrants).where(theirGrants),
          ),
          isNull(apiKeys.revokedAt),
        ),
      ),
    db
      .update(oauthGrants)
      .set({ revokedAt: now })
      .where(and(theirGrants, isNull(oauthGrants.revokedAt))),
    db.delete(accountMembers).where(eq(accountMembers.id, memberId)),
  ]);
  return { ok: true };
}
