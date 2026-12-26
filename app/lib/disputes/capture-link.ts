import { formatMoney } from "@dustinedwards/site-runtime/money";
import type { disputes } from "~/db";
import type { EvidenceFileKind } from "~/lib/disputes/evidence-files";

// What the dispute page and the capture extension (extension/) say to each other over one port. The page opens it, and
// uploads each file with its own signed-in session, so the extension never holds a login.

type Dispute = typeof disputes.$inferSelect;

export const CAPTURE_PORT = "foxhound-dispute";

export interface CaptureDispute {
  id: string;
  label: string;
  amount: string;
  reason: string;
  /** ISO 8601. */
  deadline: string | null;
  /** Bytes the dispute's files already take of Stripe's limit. */
  used: number;
}

export function captureDispute(
  dispute: Pick<
    Dispute,
    "id" | "customerName" | "amountCents" | "currency" | "reason" | "evidenceDeadline"
  >,
  used: number,
): CaptureDispute {
  return {
    id: dispute.id,
    label: dispute.customerName || "Unknown customer",
    amount: formatMoney(dispute.amountCents, dispute.currency),
    reason: dispute.reason,
    deadline: dispute.evidenceDeadline?.toISOString() ?? null,
    used,
  };
}

export type PageMessage =
  | { type: "dispute"; dispute: CaptureDispute; held: EvidenceFileKind[]; start: boolean }
  | { type: "saved"; id: string }
  | { type: "refused"; id: string; message: string };

export interface CaptureFile {
  id: string;
  kind: EvidenceFileKind;
  name: string;
  /** A PDF, in base64: a port carries JSON only. */
  base64: string;
}

export function captureUpload(file: CaptureFile): FormData {
  const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
  const form = new FormData();
  form.set("intent", "upload_file");
  form.set("kind", file.kind);
  form.set("file", new File([bytes], file.name, { type: "application/pdf" }));
  return form;
}
