import { and, asc, eq, exists, gt, inArray, isNotNull, lt, ne, or, sql } from "drizzle-orm";
import { inList } from "@dustinedwards/site-runtime/d1";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";

import type { Db } from "~/db";
import { accounts, changedRows, disputeEvidence, disputes, getDb } from "~/db";
import { DAY_MS, RETENTION_DISPUTE_FILES_DAYS } from "~/lib/constants";
import { EVIDENCE_FILE_FIELD } from "~/lib/disputes/evidence-files";
import { DISPUTE_DETAILS_ERASED, RESOLVED_DISPUTE_STATES } from "~/lib/disputes/labels";

// Evidence files are destroyed 90 days after the dispute closes (Dustin, 2026-12-03): long enough for pre-arbitration
// (docs.stripe.com/disputes/arbitration), and a file can hold an ID or card details (Tex. Bus. & Com. Code
// 521.052(b)). Stripe keeps its own copy of what was submitted. Deleting an account removes its files at once.

/** The slice of the bucket these sweeps use, so tests can pass a fake. */
export type EvidenceRetentionBucket = Pick<R2Bucket, "delete" | "list">;

/** R2's delete takes at most 1,000 keys a call (developers.cloudflare.com/r2/api/workers/workers-api-reference/). */
const R2_DELETE_MAX_KEYS = 1_000;

/** Pages of 1,000 one account deletion removes at most: far above what nine files a dispute gives any real account. */
const MAX_ACCOUNT_PAGES = 1_000;

/** Disputes cleared in one batch, and the batches one nightly run gets. */
const CLEAR_BATCH = 500;
const CLEAR_MAX_BATCHES = 20;

/** Emptied accounts one nightly run retries. */
const PENDING_CLEANUP_ACCOUNTS_PER_RUN = 50;

/** Closed, with a closing date, more than RETENTION_DISPUTE_FILES_DAYS ago. */
function closedLongAgo(now: Date) {
  const cutoff = new Date(now.getTime() - RETENTION_DISPUTE_FILES_DAYS * DAY_MS);
  return and(
    inArray(disputes.state, [...RESOLVED_DISPUTE_STATES]),
    lt(disputes.resolvedAt, cutoff),
  );
}

/**
 * Objects go first, so a failed object delete leaves the row to retry; a failed row delete leaves only a row naming
 * a gone key, removed the next night.
 */
export async function sweepClosedDisputeFiles(
  db: Db,
  bucket: EvidenceRetentionBucket,
  now: Date,
): Promise<number> {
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
    .where(and(eq(disputeEvidence.fieldName, EVIDENCE_FILE_FIELD), closedLongAgo(now)))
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
 * Blanks the customer's details on every dispute closed that long ago and deletes its evidence rows (Dustin,
 * 2026-12-30). The outcome, amounts, dates, and Stripe ids stay. An uploaded file's row is left to
 * sweepClosedDisputeFiles, because it names the object still to delete. A batch that fails is passed over for the
 * night, and the run is then recorded failed.
 */
export async function clearClosedDisputeDetails(db: Db, now: Date): Promise<number> {
  const closed = closedLongAgo(now);
  const columns = Object.keys(DISPUTE_DETAILS_ERASED) as (keyof typeof DISPUTE_DETAILS_ERASED)[];
  const writtenEvidence = and(
    eq(disputeEvidence.disputeId, disputes.id),
    eq(disputeEvidence.accountId, disputes.accountId),
    ne(disputeEvidence.fieldName, EVIDENCE_FILE_FIELD),
  );
  let cleared = 0;
  let after = "";
  const failures: string[] = [];
  for (let batch = 0; batch < CLEAR_MAX_BATCHES; batch++) {
    const rows = await db
      .select({ id: disputes.id })
      .from(disputes)
      .where(
        and(
          closed,
          gt(disputes.id, after),
          or(
            ...columns.map((column) => isNotNull(disputes[column])),
            exists(
              db
                .select({ one: sql`1` })
                .from(disputeEvidence)
                .where(writtenEvidence),
            ),
          ),
        ),
      )
      .orderBy(asc(disputes.id))
      .limit(CLEAR_BATCH);
    const last = rows.at(-1);
    if (!last) break;
    after = last.id;
    const due = and(
      inList(
        disputes.id,
        rows.map((r) => r.id),
      ),
      closed,
    );
    try {
      const [, blanked] = await db.batch([
        db.delete(disputeEvidence).where(
          exists(
            db
              .select({ one: sql`1` })
              .from(disputes)
              .where(and(writtenEvidence, due)),
          ),
        ),
        db.update(disputes).set(DISPUTE_DETAILS_ERASED).where(due),
      ]);
      cleared += changedRows(blanked);
    } catch (err) {
      failures.push(errorMessage(err));
    }
    if (rows.length < CLEAR_BATCH) break;
  }
  if (failures.length > 0)
    throw new Error(
      `${failures.length} batch(es) of closed disputes not cleared, ${cleared} dispute(s) cleared: ${failures[0]}`,
    );
  return cleared;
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
