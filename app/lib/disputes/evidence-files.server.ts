import { and, eq, exists, inArray, like, notExists, notInArray, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import type { Db } from "~/db";
import { changedRows, disputeApprovals, disputeEvidence, disputes } from "~/db";
import { DISPUTE_EVIDENCE_MAX_TOTAL_BYTES } from "~/lib/constants";
import { SUBMITTED_OR_RESOLVED } from "~/lib/disputes/approval";
import {
  EVIDENCE_FILE_FIELD,
  bytesMatchType,
  evidenceFileKind,
  evidenceObjectKey,
  evidenceObjectName,
  fileNameFromPath,
  isEvidenceFileKind,
  isEvidenceFileType,
  type EvidenceFileOutcome,
  type EvidenceFileUpload,
} from "~/lib/disputes/evidence-files";
import type { EvidenceField } from "~/lib/disputes/stripe-dispute";
import { errorMessage, scrubText } from "@dustinedwards/site-runtime/log";

// Merchant evidence files on R2, the bucket half. No money write: billing keys only off submitted_at and the outcome.

/** The bucket slice this module uses, so tests can pass a fake. */
export type EvidenceBucket = Pick<R2Bucket, "put" | "get" | "head" | "delete">;

/** A download for anything outside the allowed set. */
function storedContentType(object: { httpMetadata?: { contentType?: string } }): string {
  const declared = object.httpMetadata?.contentType ?? "";
  return isEvidenceFileType(declared) ? declared : "application/octet-stream";
}

/** No approval row, and not submitted or resolved. Joined into each write. */
function evidenceOpen(db: Db, accountId: string, dispute: SQL) {
  return and(
    dispute,
    eq(disputes.accountId, accountId),
    notInArray(disputes.state, [...SUBMITTED_OR_RESOLVED]),
    notExists(
      db
        .select({ one: sql`1` })
        .from(disputeApprovals)
        .where(
          and(
            eq(disputeApprovals.disputeId, disputes.id),
            eq(disputeApprovals.accountId, accountId),
          ),
        ),
    ),
  );
}

/** Brings the rows read from Stripe in line with what it holds now. Foxhound's and the merchant's own rows are untouched. */
export function buildStagedEvidenceSync(
  db: Db,
  input: { accountId: string; dispute: SQL; staged: EvidenceField[]; now: Date },
): [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]] {
  const open = evidenceOpen(db, input.accountId, input.dispute);
  return [
    db
      .delete(disputeEvidence)
      .where(
        and(
          eq(disputeEvidence.accountId, input.accountId),
          eq(disputeEvidence.fromStripe, true),
          inArray(
            disputeEvidence.disputeId,
            db.select({ id: disputes.id }).from(disputes).where(open),
          ),
        ),
      ),
    ...input.staged.map((field) =>
      buildEvidenceInsert(db, { ...field, now: input.now, fromStripe: true }, open),
    ),
  ];
}

function fileRowsOf(accountId: string, disputeId: string) {
  return and(
    eq(disputeEvidence.disputeId, disputeId),
    eq(disputeEvidence.accountId, accountId),
    eq(disputeEvidence.fieldName, EVIDENCE_FILE_FIELD),
  );
}

/** Inserted from the disputes row, so `guard` decides at write time whether it lands. */
export function buildEvidenceInsert(
  db: Db,
  row: { fieldName: string; fieldValue: string; now: Date; fromStripe?: boolean },
  guard: SQL | undefined,
) {
  return db.insert(disputeEvidence).select(
    db
      .select({
        id: sql<string>`${crypto.randomUUID()}`.as("id"),
        disputeId: disputes.id,
        accountId: disputes.accountId,
        fieldName: sql<string>`${row.fieldName}`.as("field_name"),
        fieldValue: sql<string>`${row.fieldValue}`.as("field_value"),
        fromStripe: sql<boolean>`${row.fromStripe ? 1 : 0}`.as("from_stripe"),
        createdAt: sql<Date>`${row.now.getTime()}`.as("created_at"),
      })
      .from(disputes)
      .where(guard),
  );
}

/** One uploaded file's row for the account's dispute, or undefined. */
async function findFileRow(
  db: Db,
  input: { accountId: string; disputeId: string; evidenceId: string },
) {
  const [row] = await db
    .select({ id: disputeEvidence.id, key: disputeEvidence.fieldValue })
    .from(disputeEvidence)
    .where(
      and(eq(disputeEvidence.id, input.evidenceId), fileRowsOf(input.accountId, input.disputeId)),
    )
    .limit(1);
  return row;
}

/** The bytes the files among a dispute's evidence rows take of Stripe's limit. */
export async function evidenceBytes(
  bucket: Pick<EvidenceBucket, "head"> | undefined,
  rows: Pick<typeof disputeEvidence.$inferSelect, "fieldName" | "fieldValue">[],
) {
  const sizes = await Promise.all(
    rows
      .filter((r) => r.fieldName === EVIDENCE_FILE_FIELD)
      .map(async (r) => (await bucket?.head(r.fieldValue))?.size ?? 0),
  );
  return sizes.reduce((sum, n) => sum + n, 0);
}

export interface UploadEvidenceFileInput {
  accountId: string;
  disputeId: string;
  file: FormDataEntryValue | null;
  kind: FormDataEntryValue | null;
  now: Date;
}

export async function uploadEvidenceFile(
  db: Db,
  bucket: EvidenceBucket | undefined,
  input: UploadEvidenceFileInput,
): Promise<EvidenceFileOutcome> {
  if (!bucket) return "uploads_unavailable";
  const { file, kind } = input;
  if (!(file instanceof File) || file.size === 0) return "file_required";
  if (!isEvidenceFileType(file.type)) return "file_type_not_allowed";
  if (file.size > DISPUTE_EVIDENCE_MAX_TOTAL_BYTES) return "file_too_large";

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!bytesMatchType(bytes, file.type)) return "file_type_not_allowed";

  if (!isEvidenceFileKind(kind)) return "file_kind_required";

  const held = await db
    .select({ fieldName: disputeEvidence.fieldName, fieldValue: disputeEvidence.fieldValue })
    .from(disputeEvidence)
    .where(fileRowsOf(input.accountId, input.disputeId));
  // A file Stripe already holds takes its kind too.
  const atStripe = and(
    eq(disputeEvidence.disputeId, input.disputeId),
    eq(disputeEvidence.accountId, input.accountId),
    eq(disputeEvidence.fromStripe, true),
    eq(disputeEvidence.fieldName, kind),
  );
  if (
    held.some((r) => evidenceFileKind(r.fieldValue) === kind) ||
    (await db.select({ id: disputeEvidence.id }).from(disputeEvidence).where(atStripe)).length > 0
  )
    return "file_kind_taken";

  // Two uploads at once can both pass this; the submission checks the total again.
  if ((await evidenceBytes(bucket, held)) + file.size > DISPUTE_EVIDENCE_MAX_TOTAL_BYTES)
    return "file_too_large";

  const key = evidenceObjectKey(
    input.accountId,
    input.disputeId,
    kind,
    evidenceObjectName(crypto.randomUUID(), file.name, file.type),
  );
  try {
    await bucket.put(key, bytes, { httpMetadata: { contentType: file.type } });
  } catch (err) {
    console.error("dispute evidence upload failed", err);
    return "upload_failed";
  }

  const kindFree = notExists(
    db
      .select({ one: sql`1` })
      .from(disputeEvidence)
      .where(
        and(
          fileRowsOf(input.accountId, input.disputeId),
          like(disputeEvidence.fieldValue, `%/${kind}/%`),
        ),
      ),
  );
  let written = 0;
  try {
    const result = await buildEvidenceInsert(
      db,
      { fieldName: EVIDENCE_FILE_FIELD, fieldValue: key, now: input.now },
      and(evidenceOpen(db, input.accountId, eq(disputes.id, input.disputeId)), kindFree),
    );
    written = changedRows(result);
  } catch (err) {
    console.error("dispute evidence row insert failed", scrubText(errorMessage(err)));
    await bucket.delete(key).catch(() => {});
    return "upload_failed";
  }
  if (written === 0) {
    // The dispute changed between the checks and the insert. Delete so no object is left that no row names.
    await bucket.delete(key).catch(() => {});
    return "not_saved";
  }
  return "uploaded";
}

export async function deleteEvidenceFile(
  db: Db,
  bucket: EvidenceBucket | undefined,
  input: { accountId: string; disputeId: string; evidenceId: string },
): Promise<EvidenceFileOutcome> {
  if (!bucket) return "uploads_unavailable";
  const row = await findFileRow(db, input);
  if (!row) return "not_found";

  const result = await db.delete(disputeEvidence).where(
    and(
      eq(disputeEvidence.id, row.id),
      fileRowsOf(input.accountId, input.disputeId),
      exists(
        db
          .select({ one: sql`1` })
          .from(disputes)
          .where(evidenceOpen(db, input.accountId, eq(disputes.id, input.disputeId))),
      ),
    ),
  );
  if (changedRows(result) === 0) return "not_saved";

  try {
    await bucket.delete(row.key);
  } catch (err) {
    console.error("dispute evidence object delete failed; orphaned object", { key: row.key }, err);
  }
  return "deleted";
}

export type EvidenceFileRead =
  | {
      outcome: "ok";
      body: ReadableStream | null;
      contentType: string;
      name: string;
    }
  | { outcome: "uploads_unavailable" }
  | { outcome: "not_found" };

export async function readEvidenceFile(
  db: Db,
  bucket: EvidenceBucket | undefined,
  input: { accountId: string; disputeId: string; evidenceId: string },
): Promise<EvidenceFileRead> {
  if (!bucket) return { outcome: "uploads_unavailable" };
  const row = await findFileRow(db, input);
  if (!row) return { outcome: "not_found" };
  const object = await bucket.get(row.key);
  if (!object) return { outcome: "not_found" };
  return {
    outcome: "ok",
    body: object.body,
    contentType: storedContentType(object),
    name: fileNameFromPath(row.key),
  };
}

/** Every file the merchant approved, or a throw: a submission happens once, so it never goes without one. */
export async function readEvidenceFilesForSubmission(
  bucket: EvidenceBucket | undefined,
  rows: { fieldName: string; fieldValue: string }[],
): Promise<EvidenceFileUpload[]> {
  const keys = rows.filter((r) => r.fieldName === EVIDENCE_FILE_FIELD).map((r) => r.fieldValue);
  if (keys.length === 0) return [];
  if (!bucket) {
    console.error("dispute evidence files unreadable: no EVIDENCE binding", { files: keys.length });
    throw new Error("Your evidence files cannot be read right now. Try again later.");
  }
  return Promise.all(
    keys.map(async (key, i) => {
      try {
        const object = await bucket.get(key);
        if (!object) throw new Error("missing from the bucket");
        return {
          name: fileNameFromPath(key),
          contentType: storedContentType(object),
          bytes: new Uint8Array(await object.arrayBuffer()),
          kind: evidenceFileKind(key),
        };
      } catch (err) {
        console.error("dispute evidence file read failed", { key }, err);
        throw new Error(
          `Evidence file ${i + 1} of ${keys.length} could not be read. Remove it, upload it again, and submit.`,
        );
      }
    }),
  );
}
