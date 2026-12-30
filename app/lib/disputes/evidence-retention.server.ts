import { and, asc, eq, inArray, isNotNull, lt } from "drizzle-orm";
import { inList } from "@dustinedwards/site-runtime/d1";
import { logEvent } from "@dustinedwards/site-runtime/log";

import type { Db } from "~/db";
import { accounts, disputeEvidence, disputes, getDb } from "~/db";
import { DAY_MS, RETENTION_DISPUTE_FILES_DAYS } from "~/lib/constants";
import { EVIDENCE_FILE_FIELD } from "~/lib/disputes/evidence-files";
import { RESOLVED_DISPUTE_STATES } from "~/lib/disputes/labels";

// Evidence files are destroyed 90 days after the dispute closes (Dustin, 2026-12-03): long enough for pre-arbitration
// (docs.stripe.com/disputes/arbitration), and a file can hold an ID or card details (Tex. Bus. & Com. Code
// 521.052(b)). Stripe keeps its own copy of what was submitted. Deleting an account removes its files at once.

/** The slice of the bucket these sweeps use, so tests can pass a fake. */
export type EvidenceRetentionBucket = Pick<R2Bucket, "delete" | "list">;

/** R2's delete takes at most 1,000 keys a call (developers.cloudflare.com/r2/api/workers/workers-api-reference/). */
const R2_DELETE_MAX_KEYS = 1_000;

/** Pages of 1,000 one account deletion removes at most: far above what nine files a dispute gives any real account. */
const MAX_ACCOUNT_PAGES = 1_000;

/** Emptied accounts one nightly run retries. */
const PENDING_CLEANUP_ACCOUNTS_PER_RUN = 50;

/**
 * Objects go first, so a failed object delete leaves the row to retry; a failed row delete leaves only a row naming
 * a gone key, removed the next night.
 */
export async function sweepClosedDisputeFiles(
  db: Db,
  bucket: EvidenceRetentionBucket,
  now: Date,
): Promise<number> {
  const cutoff = new Date(now.getTime() - RETENTION_DISPUTE_FILES_DAYS * DAY_MS);
  const rows = await db
    .select({ id: disputeEvidence.id, key: disputeEvidence.fieldValue })
    .from(disputeEvidence)
    .innerJoin(
      disputes,
      and(
        eq(disputes.id, disputeEvidence.disputeId),
        eq(disputes.accountId, disputeEvidence.accountId),
      ),
    )
    .where(
      and(
        eq(disputeEvidence.fieldName, EVIDENCE_FILE_FIELD),
        inArray(disputes.state, [...RESOLVED_DISPUTE_STATES]),
        lt(disputes.resolvedAt, cutoff),
      ),
    )
    .limit(R2_DELETE_MAX_KEYS);
  if (rows.length === 0) return 0;
  const keys = rows.map((r) => r.key).filter((k): k is string => Boolean(k));
  if (keys.length > 0) await bucket.delete(keys);
  await db.delete(disputeEvidence).where(
    inList(
      disputeEvidence.id,
      rows.map((r) => r.id),
    ),
  );
  return rows.length;
}

/**
 * Every evidence file of an account, by key prefix. Each page is listed from the start, not by cursor, because the
 * deletes change the listing.
 */
export async function deleteAccountEvidenceFiles(
  bucket: EvidenceRetentionBucket,
  accountId: string,
): Promise<number> {
  let removed = 0;
  // Bounded, so a bucket that kept refusing deletes quietly could never spin a Worker forever.
  for (let pages = 0; pages < MAX_ACCOUNT_PAGES; pages++) {
    const page = await bucket.list({ prefix: `${accountId}/`, limit: R2_DELETE_MAX_KEYS });
    const keys = page.objects.map((o) => o.key);
    if (keys.length === 0) return removed;
    await bucket.delete(keys);
    removed += keys.length;
  }
  // Thrown, not returned, so the cleanup stays owed and the nightly run takes the rest.
  throw new Error(`evidence files remain for ${accountId} after ${MAX_ACCOUNT_PAGES} pages`);
}

/** Every evidence file of an account that is gone: a failure is logged and never undoes the removal, and the account's
 *  evidence_cleanup_pending_at stays set, so the nightly retention run tries again. */
export async function clearAccountEvidenceFiles(
  env: Env,
  accountId: string,
  remove: (env: Env, accountId: string) => Promise<number> = (e, id) =>
    // Rejected, not zero, when the bucket is not bound: nothing was removed, so the cleanup stays owed.
    e.EVIDENCE
      ? deleteAccountEvidenceFiles(e.EVIDENCE, id)
      : Promise.reject(new Error("no EVIDENCE bucket is bound")),
): Promise<void> {
  try {
    await remove(env, accountId);
    await getDb(env)
      .update(accounts)
      .set({ evidenceCleanupPendingAt: null })
      .where(eq(accounts.id, accountId));
  } catch (err) {
    logEvent("account_evidence_files_delete_failed", { accountId, error: err }, { level: "error" });
  }
}

/** The nightly retry for emptied accounts whose files a failed delete left behind. Returns how many are still owed. */
export async function retryPendingEvidenceCleanup(
  env: Env,
  remove?: Parameters<typeof clearAccountEvidenceFiles>[2],
): Promise<number> {
  const db = getDb(env);
  const pending = () =>
    db
      .select({ id: accounts.id })
      .from(accounts)
      .where(isNotNull(accounts.evidenceCleanupPendingAt))
      .orderBy(asc(accounts.evidenceCleanupPendingAt))
      .limit(PENDING_CLEANUP_ACCOUNTS_PER_RUN);
  for (const { id } of await pending()) {
    // Stamped with this try, so accounts that keep failing go to the back and the rest get their turn.
    await db
      .update(accounts)
      .set({ evidenceCleanupPendingAt: new Date() })
      .where(eq(accounts.id, id));
    await clearAccountEvidenceFiles(env, id, remove);
  }
  return (await pending()).length;
}
