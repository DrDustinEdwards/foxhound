import {
  DISPUTE_EVIDENCE_ALLOWED_TYPES,
  DISPUTE_EVIDENCE_MAX_FILES,
  DISPUTE_EVIDENCE_MAX_TOTAL_BYTES,
  type DisputeEvidenceFileType,
} from "~/lib/constants";

// Merchant evidence files, the client-safe half: no database, no bucket. The
// bucket work is evidence-files.server.ts.

export const EVIDENCE_FILE_FIELD = "file_upload";

/**
 * The id the upload form carries, so the file input inside the draft form's
 * markup can belong to it through the `form` attribute (forms cannot nest).
 */
export const EVIDENCE_UPLOAD_FORM_ID = "dispute-evidence-upload";
/** The same for the Remove file buttons. */
export const EVIDENCE_DELETE_FORM_ID = "dispute-evidence-delete";

const MAX_TOTAL_LABEL = `${DISPUTE_EVIDENCE_MAX_TOTAL_BYTES / 1_000_000} MB`;

export const EVIDENCE_FILES_LIMITS_LINE = `JPG, PNG, or PDF. Up to ${DISPUTE_EVIDENCE_MAX_FILES} files and ${MAX_TOTAL_LABEL} in total per dispute. Stripe also refuses evidence of 50 pages or more.`;

/**
 * In the upload control's place while the EVIDENCE bucket is not bound. Copy
 * about an unbuilt feature says not built, never "cannot".
 */
export const EVIDENCE_FILES_UNAVAILABLE_LINE = "File uploads are not available yet.";

export const EVIDENCE_FILE_REMOVE_CONFIRM = "Remove this file?";

/**
 * Every named outcome of the file paths. A route answers one of these, never a
 * bare failure.
 */
export type EvidenceFileOutcome =
  | "uploaded"
  | "deleted"
  | "uploads_unavailable"
  | "evidence_locked"
  | "file_required"
  | "file_type_not_allowed"
  | "file_too_large"
  | "max_files_exceeded"
  | "upload_failed"
  | "delete_failed"
  | "not_saved"
  | "not_found";

/** What the merchant reads for each outcome. */
export const EVIDENCE_FILE_MESSAGES: Record<EvidenceFileOutcome, string> = {
  uploaded: "",
  deleted: "",
  uploads_unavailable: EVIDENCE_FILES_UNAVAILABLE_LINE,
  evidence_locked: "This dispute's evidence is locked: it has been approved or submitted.",
  file_required: "Choose a file to upload.",
  file_type_not_allowed: "Only JPG, PNG, or PDF files are allowed.",
  file_too_large: `A dispute's files can total ${MAX_TOTAL_LABEL} at most.`,
  max_files_exceeded: `Maximum ${DISPUTE_EVIDENCE_MAX_FILES} files per dispute.`,
  upload_failed: "Upload failed.",
  delete_failed: "Could not remove the file.",
  not_saved: "This dispute changed, so nothing was saved. Reload to see the current evidence.",
  not_found: "That file was not found.",
};

/** The HTTP status each outcome answers with. */
export const EVIDENCE_FILE_STATUS: Record<EvidenceFileOutcome, number> = {
  uploaded: 200,
  deleted: 200,
  uploads_unavailable: 503,
  evidence_locked: 409,
  file_required: 400,
  file_type_not_allowed: 400,
  file_too_large: 400,
  max_files_exceeded: 400,
  upload_failed: 500,
  delete_failed: 500,
  not_saved: 409,
  not_found: 404,
};

export function isEvidenceFileType(type: string): type is DisputeEvidenceFileType {
  return (DISPUTE_EVIDENCE_ALLOWED_TYPES as readonly string[]).includes(type);
}

export function fileNameFromPath(path: string): string {
  return path.split("/").pop() ?? path;
}

/**
 * Whether the file's first bytes are the type it declares. JPEG starts FF D8
 * FF, PNG 89 50 4E 47 0D 0A 1A 0A, PDF "%PDF-".
 */
export function bytesMatchType(head: Uint8Array, type: DisputeEvidenceFileType): boolean {
  const starts = (sig: number[]) => sig.every((b, i) => head[i] === b);
  if (type === "image/jpeg") return starts([0xff, 0xd8, 0xff]);
  if (type === "image/png") return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return starts([0x25, 0x50, 0x44, 0x46, 0x2d]);
}

const TYPE_EXTENSION: Record<DisputeEvidenceFileType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "application/pdf": "pdf",
};

export function evidenceObjectName(
  uuid: string,
  originalName: string,
  type: DisputeEvidenceFileType,
): string {
  const parts = originalName.split(".");
  const ext =
    parts.length > 1
      ? (parts.pop() ?? "")
          .toLowerCase()
          .replace(/[^a-z0-9]/g, "")
          .slice(0, 8)
      : "";
  return `${uuid}.${ext || TYPE_EXTENSION[type]}`;
}

export function evidenceObjectKey(accountId: string, disputeId: string, name: string): string {
  return `${accountId}/${disputeId}/${name}`;
}

/** The account-scoped view link the section's file names open. */
export function evidenceFileHref(disputeId: string, evidenceId: string): string {
  return `/disputes/${encodeURIComponent(disputeId)}/files/${encodeURIComponent(evidenceId)}`;
}

export const STRIPE_FILE_SLOTS = [
  "receipt",
  "service_documentation",
  "shipping_documentation",
  "customer_communication",
  "uncategorized_file",
] as const;

/** One file read from the bucket for the submission. */
export interface EvidenceFileUpload {
  name: string;
  contentType: string;
  bytes: Uint8Array;
  slot?: number;
}
