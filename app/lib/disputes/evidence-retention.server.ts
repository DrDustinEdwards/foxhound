import { and, eq, inArray, lt } from "drizzle-orm";
import { inList } from "@dustinedwards/site-runtime/d1";
import { logEvent } from "@dustinedwards/site-runtime/log";

import type { Db } from "~/db";
import { disputeEvidence, disputes } from "~/db";
import { DAY_MS, RETENTION_DISPUTE_FILES_DAYS } from "~/lib/constants";
import { EVIDENCE_FILE_FIELD } from "~/lib/disputes/evidence-files";

// How long merchants' evidence files stay in R2 (Dustin, 2026-12-03): 90 days after the dispute closes, long enough
// for the bank's ruling and any pre-arbitration round (docs.stripe.com/disputes/arbitration), then destroyed, since a
// file can hold an ID or card details (Tex. Bus. & Com. Code 521.052(b)). Stripe keeps its own copy of what was
// submitted. Deleting an account removes its files at once.

/** The slice of the bucket these sweeps use, so tests can pass a fake. */
export type EvidenceRetentionBucket = Pick<R2Bucket, "delete" | "list">;

/** R2's delete takes at most 1,000 keys a call (developers.cloudflare.com/r2/api/workers/workers-api-reference/). */
const R2_DELETE_MAX_KEYS = 1_000;

/** Pages of 1,000 one account deletion removes at most: far above what five files a dispute gives any real account. */
const MAX_ACCOUNT_PAGES = 1_000;

/** A dispute that has a ruling or was closed: its files are no longer needed once the window passes. */
const CLOSED_STATES = ["resolved_won", "resolved_lost", "inquiry_closed"] as const;

/**
 * One night's batch: delete up to 1,000 file objects of disputes closed more than the window ago, then their rows.
 * The objects go first, so a failed object delete leaves the row for the next night and nothing is lost track of;
 * a failed row delete after that only leaves a row naming a key that is already gone, which the next night removes.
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
        inArray(disputes.state, [...CLOSED_STATES]),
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
 * Every evidence file stored for one Foxhound account, removed by its key prefix (evidenceObjectKey). Each page is
 * listed from the start again after the last one was deleted, rather than by a cursor into a listing that the
 * deletes have changed, until the prefix is empty.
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
  return removed;
}

/** Every evidence file of an account that is gone, best effort: a failure is logged (an operator can remove the
 *  prefix) and never undoes the removal. */
export async function clearAccountEvidenceFiles(
  env: Env,
  accountId: string,
  remove: (env: Env, accountId: string) => Promise<number> = (e, id) =>
    e.EVIDENCE ? deleteAccountEvidenceFiles(e.EVIDENCE, id) : Promise.resolve(0),
): Promise<void> {
  try {
    await remove(env, accountId);
  } catch (err) {
    logEvent("account_evidence_files_delete_failed", { accountId, error: err }, { level: "error" });
  }
}
