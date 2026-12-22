import { accessAdmin } from "@dustinedwards/site-runtime/access";
import { base64url, sha256Hex } from "@dustinedwards/site-runtime/encoding";
import { and, asc, desc, eq, isNull } from "drizzle-orm";

import type { Db } from "~/db";
import { accountMembers, accounts, adminImpersonations, user } from "~/db";
import { readCookie } from "@dustinedwards/site-runtime/headers";
import { bare, setHostCookie } from "~/lib/http/cookies";
import type { Membership } from "~/lib/auth/account";
import { MEMBER_ROLE, MEMBER_STATUS } from "~/lib/auth/roles";

import { buildAdminAuditLogInsert, logAdminAction } from "./audit.server";

export const IMPERSONATION_COOKIE = "__Host-fh_view_as";
const IMPERSONATION_TTL_MS = 30 * 60 * 1000;
export const IMPERSONATION_STOP_PATH = "/admin/view-as/stop";
export const IMPERSONATION_READ_ONLY_MESSAGE =
  "You are viewing this merchant read-only. Nothing can be changed while viewing as a merchant.";

function readToken(request: Request): string | null {
  return readCookie(request, bare(IMPERSONATION_COOKIE)) || null;
}

/** Cookie presence only, no database: what the read-only gate keys on. */
export function hasImpersonationCookie(request: Request): boolean {
  return readToken(request) !== null;
}

function setImpersonationCookieHeader(token: string): string {
  return setHostCookie(IMPERSONATION_COOKIE, token, IMPERSONATION_TTL_MS / 1000);
}

export function clearImpersonationCookieHeader(): string {
  return setHostCookie(IMPERSONATION_COOKIE, "", 0);
}

function newToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * Opens a 30-minute read-only view of `accountId` for `adminEmail`: the row and
 * its impersonation_start audit row in one batch. Returns the Set-Cookie value,
 * or null when the account does not exist.
 */
export async function startImpersonation(
  db: Db,
  input: { adminEmail: string; accountId: string; now: Date },
): Promise<{ setCookie: string } | null> {
  const [account] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.id, input.accountId))
    .limit(1);
  if (!account) return null;

  const token = newToken();
  const id = crypto.randomUUID();
  const expiresAt = new Date(input.now.getTime() + IMPERSONATION_TTL_MS);
  const audit = buildAdminAuditLogInsert(db, {
    actorEmail: input.adminEmail,
    action: "impersonation_start",
    metadata: {
      accountId: input.accountId,
      impersonationId: id,
      expiresAt: expiresAt.toISOString(),
    },
  });
  await db.batch([
    db.insert(adminImpersonations).values({
      id,
      tokenHash: await sha256Hex(token),
      adminEmail: input.adminEmail,
      accountId: input.accountId,
      startedAt: input.now,
      expiresAt,
    }),
    audit.statement,
  ]);
  return { setCookie: setImpersonationCookieHeader(token) };
}

/**
 * Ends an open row and logs impersonation_stop, once: the update only matches a
 * row still open, so a second Stop, or Stop racing expiry, logs nothing.
 */
async function endImpersonation(
  db: Db,
  row: { id: string; accountId: string },
  actorEmail: string,
  reason: "stopped" | "expired",
  now: Date,
): Promise<void> {
  const ended = await db
    .update(adminImpersonations)
    .set({ endedAt: now, endReason: reason })
    .where(and(eq(adminImpersonations.id, row.id), isNull(adminImpersonations.endedAt)))
    .returning({ id: adminImpersonations.id });
  if (ended.length === 0) return;
  await logAdminAction(db, {
    actorEmail,
    action: "impersonation_stop",
    metadata: { accountId: row.accountId, impersonationId: row.id, reason },
  });
}

async function findByToken(db: Db, token: string) {
  const [row] = await db
    .select()
    .from(adminImpersonations)
    .where(eq(adminImpersonations.tokenHash, await sha256Hex(token)))
    .limit(1);
  return row ?? null;
}

/**
 * Stop: ends the request's open row, if any, and returns the account it was on
 * so the admin lands back on that merchant's page.
 */
export async function stopImpersonation(
  db: Db,
  request: Request,
  actorEmail: string,
  now: Date,
): Promise<{ accountId: string } | null> {
  const token = readToken(request);
  if (!token) return null;
  const row = await findByToken(db, token);
  if (!row) return null;
  await endImpersonation(db, row, actorEmail, "stopped", now);
  return { accountId: row.accountId };
}

export interface ActiveImpersonation {
  adminEmail: string;
  membership: Membership;
  userId: string;
  userName: string;
  email: string;
}

export async function resolveImpersonation(
  env: Env,
  db: Db,
  request: Request,
  now: Date,
): Promise<ActiveImpersonation | null> {
  const token = readToken(request);
  if (!token) return null;
  const row = await findByToken(db, token);
  if (!row || row.endedAt) return null;
  if (row.expiresAt.getTime() <= now.getTime()) {
    await endImpersonation(db, row, row.adminEmail, "expired", now);
    return null;
  }

  const admin = await accessAdmin(request, env);
  if (!admin || admin.email !== row.adminEmail) return null;

  const [member] = await db
    .select({
      memberId: accountMembers.id,
      accountName: accounts.name,
      role: accountMembers.role,
      userId: accountMembers.userId,
      userName: user.name,
      email: user.email,
    })
    .from(accounts)
    .leftJoin(
      accountMembers,
      and(
        eq(accountMembers.accountId, accounts.id),
        eq(accountMembers.status, MEMBER_STATUS.ACTIVE),
      ),
    )
    .leftJoin(user, eq(user.id, accountMembers.userId))
    .where(eq(accounts.id, row.accountId))
    .orderBy(desc(eq(accountMembers.role, MEMBER_ROLE.OWNER)), asc(accountMembers.createdAt))
    .limit(1);
  if (!member) return null;

  const viewAsId = `${row.accountId}_view_as`;
  return {
    adminEmail: row.adminEmail,
    membership: {
      memberId: member.memberId ?? viewAsId,
      accountId: row.accountId,
      accountName: member.accountName,
      role: member.role ?? MEMBER_ROLE.OWNER,
      // The admin's own device theme: viewing as a merchant never adopts their stored theme.
      theme: null,
    },
    userId: member.userId ?? viewAsId,
    userName: member.userName ?? member.accountName ?? "",
    email: member.email ?? row.adminEmail,
  };
}
