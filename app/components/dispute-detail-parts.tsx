// Parts of the dispute detail page (routes/app/disputes/detail.tsx split): the
// approve button, field rows and the evidence file forms.

import { formatDate } from "capsomer/behavior/time";
import { DISPUTE_EVIDENCE_ALLOWED_TYPES, DISPUTE_EVIDENCE_MAX_TOTAL_BYTES } from "~/lib/constants";
import { useFetcher } from "react-router";
import { CaptureEvidence } from "~/components/capture-evidence";
import type { CaptureDispute } from "~/lib/disputes/capture-link";
import { Panel } from "capsomer/react/panel";
import { FileAttach } from "capsomer/react/file-attach";
import "capsomer/file-attach.css";
import { UNSAVED_APPROVE_LINE } from "~/lib/disputes/detail";
import {
  EVIDENCE_DELETE_FORM_ID,
  EVIDENCE_FILE_KINDS,
  evidenceFileKind,
  isEvidenceFileKind,
  evidenceKindLabel,
  EVIDENCE_FILE_REMOVE_CONFIRM,
  EVIDENCE_FILES_UNAVAILABLE_LINE,
  EVIDENCE_UPLOAD_FORM_ID,
  evidenceFileHref,
} from "~/lib/disputes/evidence-files";
import { confirmSubmit } from "capsomer/behavior/confirm-dialog";
import type { action } from "~/routes/app/disputes/detail";

/**
 * The Approve button. Approve submits the SAVED draft, so while
 * the page holds unsaved edits it is held back, focusable, with the reason in
 * visible text beside it, never a silent drop of the merchant's edits.
 */
export function ApproveButton({
  label,
  approving,
  dirty,
}: {
  label: string;
  approving: boolean;
  dirty: boolean;
}) {
  const held = approving || dirty;
  return (
    <div className="cap-cluster" data-gap="4">
      <button
        type="submit"
        className="cap-btn"
        data-variant="primary"
        aria-disabled={held ? true : undefined}
        aria-describedby={dirty ? "dispute_approve_unsaved" : undefined}
        onClick={(e) => {
          if (held) e.preventDefault();
        }}
      >
        {approving ? "Submitting..." : label}
      </button>
      {dirty ? (
        <span id="dispute_approve_unsaved" className="fh-small fh-soft">
          {UNSAVED_APPROVE_LINE}
        </span>
      ) : null}
    </div>
  );
}

/** A row: the label in a 140px column, the value beside it. Multi-line evidence keeps its line breaks. */
export function FieldRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="fh-dispute-fact">
      <dt className="fh-dispute-fact-label fh-quiet">{label}</dt>
      <dd className="fh-dispute-fact-value fh-pre-line fh-text">{value}</dd>
    </div>
  );
}

/** The fetcher keys the evidence file section and its forms share. */
const UPLOAD_FETCHER_KEY = "dispute-evidence-upload";
const DELETE_FETCHER_KEY = "dispute-evidence-delete";

/** The upload and remove forms, rendered after the draft form because forms cannot nest. The section's file input and Remove file buttons belong to them through the form attribute. */
export function EvidenceFileForms() {
  const upload = useFetcher<typeof action>({ key: UPLOAD_FETCHER_KEY });
  const remove = useFetcher<typeof action>({ key: DELETE_FETCHER_KEY });
  return (
    <>
      <upload.Form id={EVIDENCE_UPLOAD_FORM_ID} method="post" encType="multipart/form-data" hidden>
        <input type="hidden" name="intent" value="upload_file" />
      </upload.Form>
      <remove.Form id={EVIDENCE_DELETE_FORM_ID} method="post" hidden>
        <input type="hidden" name="intent" value="delete_file" />
      </remove.Form>
    </>
  );
}

/** The dispute's file uploads on Capsomer's FileAttach: a "What the file is" list of the kinds not yet taken, an "Upload file" control while one is left, the files by kind and date with "Remove file". Choosing a file uploads it at once, after the part's checks; without script its Upload button posts the same form. Read-only once approved or submitted, and in the demo. With no bucket bound, the upload control's place says so. */
export function EvidenceFiles({
  disputeId,
  files,
  inStripe,
  editable,
  available,
  capture,
}: {
  disputeId: string;
  /** The evidence fields Stripe already holds. */
  inStripe: ReadonlySet<string>;
  files: { id: string; fieldValue: string; createdAt: Date }[];
  editable: boolean;
  available: boolean;
  /** What the capture extension needs to know of the dispute; null while the extension is not in the store. */
  capture: { extensionId: string; dispute: CaptureDispute } | null;
}) {
  const upload = useFetcher<typeof action>({ key: UPLOAD_FETCHER_KEY });
  const remove = useFetcher<typeof action>({ key: DELETE_FETCHER_KEY });
  const canChange = editable && available;

  const resultError = (d: unknown) =>
    d && typeof d === "object" && "fileOutcome" in d && "error" in d ? String(d.error) : null;

  const taken = new Set<string>([...inStripe, ...files.map((f) => evidenceFileKind(f.fieldValue))]);
  const kindsLeft = EVIDENCE_FILE_KINDS.filter((k) => !taken.has(k.value));

  return (
    <Panel title="Evidence files">
      {capture ? (
        <CaptureEvidence
          key={disputeId}
          {...capture}
          held={[...taken].filter(isEvidenceFileKind)}
          editable={canChange}
        />
      ) : null}
      {canChange && kindsLeft.length > 0 ? (
        <div className="fh-mb-5-5">
          <div className="cap-select-wrap">
            <select
              // Back to the placeholder once that kind has its file.
              key={kindsLeft.length}
              className="cap-select"
              name="kind"
              form={EVIDENCE_UPLOAD_FORM_ID}
              aria-label="What the file is"
              defaultValue=""
            >
              <option value="">What is the file?</option>
              {kindsLeft.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : null}
      <FileAttach
        files={files.map((f) => ({
          id: f.id,
          name: evidenceKindLabel(evidenceFileKind(f.fieldValue)),
          href: available ? evidenceFileHref(disputeId, f.id) : undefined,
          meta: formatDate(f.createdAt, { style: "medium" }) ?? "",
        }))}
        form={EVIDENCE_UPLOAD_FORM_ID}
        accept={DISPUTE_EVIDENCE_ALLOWED_TYPES.join(",")}
        maxBytes={DISPUTE_EVIDENCE_MAX_TOTAL_BYTES}
        // A locked dispute takes no more files, so the list holds what it has.
        maxFiles={canChange ? files.length + kindsLeft.length : files.length}
        pending={upload.state !== "idle"}
        onFiles={(_chosen, input) => {
          if (input.form)
            void upload.submit(input.form, { method: "post", encType: "multipart/form-data" });
        }}
        error={resultError(upload.data) ?? resultError(remove.data)}
        unavailable={editable && !available ? EVIDENCE_FILES_UNAVAILABLE_LINE : undefined}
        renderRemove={
          canChange
            ? (f) => (
                <button
                  type="submit"
                  form={EVIDENCE_DELETE_FORM_ID}
                  name="evidence_id"
                  value={f.id}
                  className="cap-btn"
                  data-variant="quiet"
                  data-size="sm"
                  aria-label={`Remove file ${f.name}`}
                  onClick={(e) =>
                    confirmSubmit(e, { title: EVIDENCE_FILE_REMOVE_CONFIRM, action: "Remove file" })
                  }
                >
                  Remove file
                </button>
              )
            : undefined
        }
      />
    </Panel>
  );
}
