// Revoking a disconnected Stripe grant, and retrying one that failed. ONLY A CONNECT GRANT IS REVOKED: Stripe
// refuses oauth.deauthorize for an app install ("V2 Accounts cannot be disconnected via this endpoint"). The merchant
// ends an install by uninstalling the app, which sends apps.install.deleted.

import { and, eq, isNotNull } from "drizzle-orm";
import { inList } from "@dustinedwards/site-runtime/d1";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";

import { type Db, getDb, stripeConnections } from "~/db";

import { type DeauthorizeResult, deauthorizeConnectedAccount } from "./connect";
import { findLiveAttachment } from "./connections.server";

export type Deauthorize = (env: Env, stripeUserId: string) => Promise<DeauthorizeResult>;

export interface DeauthorizeFailure {
  connectionId: string;
  stripeUserId: string;
  error: string;
  /** False when the retry stamp failed too, so the grant needs a manual revoke. Set on the first revoke only. */
  queued?: boolean;
}

const STAMP_ATTEMPTS = 2;

/** True only when a row took the stamp. */
async function stampRetry(env: Env, connectionId: string, now: Date): Promise<boolean> {
  for (let attempt = 0; attempt < STAMP_ATTEMPTS; attempt++) {
    try {
      const rows = await getDb(env)
        .update(stripeConnections)
        .set({ deauthorizeFailedAt: now })
        .where(eq(stripeConnections.id, connectionId))
        .returning({ id: stripeConnections.id });
      if (rows.length > 0) return true;
      console.error(`deauthorize retry stamp matched no row for connection ${connectionId}`);
    } catch (err) {
      console.error(`could not queue the deauthorize retry for connection ${connectionId}:`, err);
    }
  }
  return false;
}

/** Never undoes the disconnect: a revoke that went through clears the stamp the disconnect wrote, and a failure keeps it for the retry cron and is returned. */
export async function revokeDisconnectedGrants(
  env: Env,
  connections: ReadonlyArray<{ id: string; stripeUserId: string }>,
  now: Date,
  deauthorize: Deauthorize = deauthorizeConnectedAccount,
): Promise<DeauthorizeFailure[]> {
  const failures: DeauthorizeFailure[] = [];
  const installs = await appInstallIds(
    getDb(env),
    connections.map((c) => c.id),
  );
  for (const c of connections) {
    const result = installs.has(c.id) ? { ok: true } : await deauthorize(env, c.stripeUserId);
    if (result.ok) {
      // A stamp left behind only makes the cron revoke again.
      await clearPending(getDb(env), c.id).catch((err) =>
        logEvent(
          "deauthorize_stamp_not_cleared",
          { connectionId: c.id, error: errorMessage(err) },
          { level: "error" },
        ),
      );
      continue;
    }
    const error = result.error ?? "unknown error";
    const queued = await stampRetry(env, c.id, now);
    console.error(
      `stripe deauthorize failed for connection ${c.id}, ${queued ? "queued for retry" : "NOT queued for retry"}:`,
      error,
    );
    failures.push({
      connectionId: c.id,
      stripeUserId: c.stripeUserId,
      error: queued ? error : `${error} (not queued for retry: revoke manually)`,
      queued,
    });
  }
  return failures;
}

async function appInstallIds(db: Db, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: stripeConnections.id })
    .from(stripeConnections)
    .where(and(inList(stripeConnections.id, ids), eq(stripeConnections.kind, "app")));
  return new Set(rows.map((r) => r.id));
}

export interface DeauthorizeRetryResult {
  revoked: number;
  /** Cleared without a call: a Stripe App install, which has no Connect grant. */
  appInstalls: number;
  /** Cleared without a call: live on a Foxhound account again, and a revoke would cut that connection. */
  superseded: number;
  failed: DeauthorizeFailure[];
}

export async function retryFailedDeauthorizations(
  env: Env,
  db: Db,
  deauthorize: Deauthorize = deauthorizeConnectedAccount,
): Promise<DeauthorizeRetryResult> {
  const pending = await db
    .select({
      id: stripeConnections.id,
      stripeUserId: stripeConnections.stripeUserId,
      kind: stripeConnections.kind,
    })
    .from(stripeConnections)
    .where(
      and(
        isNotNull(stripeConnections.deauthorizeFailedAt),
        isNotNull(stripeConnections.disconnectedAt),
      ),
    );

  const result: DeauthorizeRetryResult = { revoked: 0, appInstalls: 0, superseded: 0, failed: [] };
  for (const row of pending) {
    if (row.kind === "app") {
      await clearPending(db, row.id);
      result.appInstalls += 1;
      continue;
    }
    if (
      (await findLiveAttachment(db, row.stripeUserId, [], { grantOnly: true })).status !==
      "unattached"
    ) {
      await clearPending(db, row.id);
      result.superseded += 1;
      continue;
    }
    const attempt = await deauthorize(env, row.stripeUserId);
    if (attempt.ok) {
      await clearPending(db, row.id);
      result.revoked += 1;
    } else {
      result.failed.push({
        connectionId: row.id,
        stripeUserId: row.stripeUserId,
        error: attempt.error ?? "unknown error",
      });
    }
  }
  return result;
}

async function clearPending(db: Db, connectionId: string): Promise<void> {
  await db
    .update(stripeConnections)
    .set({ deauthorizeFailedAt: null })
    .where(eq(stripeConnections.id, connectionId));
}

export function describeDeauthorizeRetry(result: DeauthorizeRetryResult): string {
  const installs = result.appInstalls > 0 ? `, ${result.appInstalls} app install(s) cleared` : "";
  return `${result.revoked} revoked, ${result.superseded} superseded by a live reconnect, ${result.failed.length} still failing${installs}`;
}

/** The alert text when a grant is still not revoked after the retry, or null. */
export function deauthorizeRetryFailureError(result: DeauthorizeRetryResult): string | null {
  if (result.failed.length === 0) return null;
  const detail = result.failed.map((f) => `connection ${f.connectionId}: ${f.error}`).join("; ");
  return `${result.failed.length} Stripe grant(s) still not revoked after disconnect: ${detail}`;
}
