/// <reference types="chrome" />
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { formatDate } from "capsomer/behavior/time";
import { Button } from "capsomer/react/button";
import { Field, TextField } from "capsomer/react/field";
import { Panel } from "capsomer/react/panel";
import { Select } from "capsomer/react/select";
import { Status } from "capsomer/react/status";
import { DISPUTE_EVIDENCE_MAX_TOTAL_BYTES } from "~/lib/constants";
import { HOUND_MARK_PATH, HOUND_MARK_VIEWBOX } from "~/lib/brand/hound-mark";
import {
  EVIDENCE_FILE_KINDS,
  evidenceKindLabel,
  type EvidenceFileKind,
} from "~/lib/disputes/evidence-files";
import { EVIDENCE_REASONS, evidenceNeeds, type EvidenceNeed } from "~/lib/disputes/evidence-needs";
import { humanizeDisputeReason } from "~/lib/disputes/labels";
import { Editor, useBlobImage } from "./editor";
import { buildPdfs } from "./pages";
import { list, onChange, read, remove, setState, update, type Capture, type Case } from "./store";
import "./panel.css";

interface Kept {
  cases: Case[];
  captures: Capture[];
  activeCase: string | null;
  notice: string | null;
}

function useKept(): Kept | null {
  const [kept, setKept] = useState<Kept | null>(null);
  useEffect(() => {
    let latest = 0;
    async function load() {
      const turn = ++latest;
      const [cases, captures, state] = await Promise.all([
        list("cases"),
        list("captures"),
        read("state", "state"),
      ]);
      // Two quick changes can finish reading out of order; the last one started has both.
      if (turn !== latest) return;
      setKept({
        cases,
        captures: captures.sort((a, b) => a.takenAt - b.takenAt),
        activeCase: state?.activeCase ?? null,
        notice: state?.notice ?? null,
      });
    }
    void load();
    return onChange(() => void load());
  }, []);
  return kept;
}

/** The dispute's kinds in order, with any other kind the merchant saved a page for. */
function needsOf(open: Case, captures: Capture[]): EvidenceNeed[] {
  const needs = evidenceNeeds(open.reason);
  const extra = EVIDENCE_FILE_KINDS.filter(
    ({ value }) =>
      !needs.some((n) => n.kind === value) &&
      (open.held.includes(value) ||
        captures.some((c) => c.kind === value && (c.caseId === open.id || c.caseId === null))),
  );
  return [...needs, ...extra.map(({ value }) => ({ kind: value, hint: "" }))];
}

function download(pdf: Uint8Array<ArrayBuffer>, name: string) {
  const url = URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function base64(bytes: Uint8Array): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes as Uint8Array<ArrayBuffer>]));
  });
}

function Thumbnail({ capture, removable }: { capture: Capture; removable: boolean }) {
  const picture = useBlobImage(capture.image);
  return (
    <li className="fx-capture">
      <img ref={picture} alt="" />
      <span className="fx-capture-title">{capture.title || capture.url}</span>
      {removable ? (
        <Button
          size="sm"
          variant="quiet"
          aria-label={`Remove ${capture.title || capture.url}`}
          onClick={() => void remove("captures", capture.id)}
        >
          Remove
        </Button>
      ) : null}
    </li>
  );
}

/** A page kept for every dispute is removed from its own list, never from inside one dispute. */
function CaptureList({ captures, caseId }: { captures: Capture[]; caseId: string | null }) {
  return captures.length ? (
    <ul className="fx-captures">
      {captures.map((c) => (
        <Thumbnail key={c.id} capture={c} removable={c.caseId === caseId} />
      ))}
    </ul>
  ) : null;
}

function NewDispute({ onDone }: { onDone: () => void }) {
  const [reason, setReason] = useState("fraudulent");
  const [label, setLabel] = useState("");
  return (
    <form
      className="cap-stack"
      data-gap="4"
      onSubmit={(e) => {
        e.preventDefault();
        const id = crypto.randomUUID();
        void update("cases", id, () => ({
          id,
          label: label.trim(),
          amount: "",
          reason,
          deadline: null,
          used: 0,
          url: null,
          held: [],
          outbox: [],
          refused: [],
        })).then(() => setState({ activeCase: id }));
        onDone();
      }}
    >
      <Field label="Dispute reason in Stripe">
        {(p) => (
          <Select
            {...p}
            value={reason}
            onChange={(e) => setReason(e.currentTarget.value)}
            options={EVIDENCE_REASONS.map((r) => ({ value: r, label: humanizeDisputeReason(r) }))}
          />
        )}
      </Field>
      <TextField
        label="Customer or amount"
        required
        pattern=".*\S.*"
        value={label}
        onChange={(e) => setLabel(e.currentTarget.value)}
      />
      <div className="cap-cluster" data-gap="3">
        <Button type="submit" variant="primary">
          Add dispute
        </Button>
        <Button type="button" variant="quiet" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function OpenCase({ open, captures }: { open: Case; captures: Capture[] }) {
  const [error, setError] = useState<string | null>(null);
  const [building, setBuilding] = useState(false);
  const usable = captures.filter((c) => c.caseId === open.id || c.caseId === null);
  const needs = needsOf(open, captures);
  const ofKind = (kind: EvidenceFileKind) => usable.filter((c) => c.kind === kind);
  const waiting = new Set(open.outbox.map((f) => f.kind));
  const groups = needs
    .filter((n) => !open.held.includes(n.kind) && !waiting.has(n.kind))
    .map((n) => ofKind(n.kind))
    .filter((g) => g.length > 0);

  async function build() {
    setError(null);
    setBuilding(true);
    const sending = open.outbox.reduce((sum, f) => sum + f.base64.length * 0.75, 0);
    const room = DISPUTE_EVIDENCE_MAX_TOTAL_BYTES - open.used - sending;
    try {
      if (!open.url) {
        const [pdf] = await buildPdfs([groups.flat()], room);
        download(pdf!, `Dispute evidence ${open.label}.pdf`);
        return;
      }
      const pdfs = await buildPdfs(groups, room);
      const files = await Promise.all(
        pdfs.map(async (pdf, i) => {
          const kind = groups[i]![0]!.kind!;
          return {
            id: crypto.randomUUID(),
            kind,
            name: `${evidenceKindLabel(kind)}.pdf`,
            base64: await base64(pdf),
          };
        }),
      );
      await update("cases", open.id, (row) =>
        row ? { ...row, refused: [], outbox: [...row.outbox, ...files] } : undefined,
      );
      await chrome.runtime.sendMessage({ deliver: open.id });
    } catch (err) {
      setError(err instanceof Error ? err.message : "The PDF could not be made.");
    } finally {
      setBuilding(false);
    }
  }

  /** Takes back the files the dispute page has not answered for. */
  const stop = () => update("cases", open.id, (row) => (row ? { ...row, outbox: [] } : undefined));

  async function removeCase() {
    for (const c of captures.filter((c) => c.caseId === open.id)) await remove("captures", c.id);
    await remove("cases", open.id);
    await setState({ activeCase: null });
  }

  const deadline = open.deadline ? formatDate(new Date(open.deadline), { style: "medium" }) : null;
  return (
    <>
      <p className="fx-quiet">
        {[open.amount, humanizeDisputeReason(open.reason)].filter(Boolean).join(" · ")}
        {deadline ? (
          <>
            <br />
            Respond by {deadline}
          </>
        ) : null}
      </p>
      <ul className="fx-needs">
        {needs.map(({ kind, hint }) => {
          const mine = ofKind(kind);
          const held = open.held.includes(kind);
          const refused = open.refused.find((r) => r.kind === kind);
          return (
            <li key={kind}>
              <div className="fx-need">
                <h2>{evidenceKindLabel(kind)}</h2>
                {held ? (
                  <Status tone="ok">In Foxhound</Status>
                ) : waiting.has(kind) ? (
                  <Status tone="info" running>
                    Adding
                  </Status>
                ) : mine.length ? (
                  <Status tone="ok">Captured</Status>
                ) : null}
              </div>
              {refused ? <p className="fx-refused">{refused.message}</p> : null}
              {!held && !mine.length && hint ? <p className="fx-quiet">{hint}</p> : null}
              <CaptureList captures={mine} caseId={open.id} />
            </li>
          );
        })}
      </ul>
      {error ? (
        <p role="alert" className="fx-refused">
          {error}
        </p>
      ) : null}
      <div className="cap-cluster" data-gap="3">
        <Button
          variant="primary"
          pending={building}
          disabledReason={groups.length ? undefined : "Capture a page first"}
          onClick={() => void build()}
        >
          {open.url ? "Add to dispute" : "Download PDF"}
        </Button>
        {waiting.size ? (
          <Button variant="quiet" onClick={() => void stop()}>
            Stop adding
          </Button>
        ) : null}
        <Button variant="quiet" onClick={() => void removeCase()}>
          Remove dispute
        </Button>
      </div>
      {open.url ? null : (
        <>
          <p className="fx-quiet">Upload the PDF when you counter the dispute in Stripe.</p>
          <p className="fx-quiet">
            <a href="https://foxhoundapp.com/product/disputes" target="_blank" rel="noreferrer">
              Foxhound
            </a>{" "}
            drafts dispute responses for you to approve.
          </p>
        </>
      )}
    </>
  );
}

function App() {
  const kept = useKept();
  const [adding, setAdding] = useState(false);
  const [forEvery, setForEvery] = useState(false);
  if (!kept) return null;
  const { cases, captures, notice } = kept;
  const open = cases.find((c) => c.id === kept.activeCase);
  const unsaved = captures.filter((c) => c.kind === null);
  const fresh = unsaved[0];
  const library = captures.filter((c) => c.kind !== null && c.caseId === null);

  return (
    <main className="cap-stack" data-gap="5">
      <header className="fx-head">
        <svg viewBox={HOUND_MARK_VIEWBOX} aria-hidden="true">
          <path fillRule="evenodd" d={HOUND_MARK_PATH} />
        </svg>
        <h1>Dispute evidence</h1>
      </header>
      {notice ? (
        <p role="alert" className="fx-refused">
          {notice}
        </p>
      ) : null}
      {unsaved.length > 1 ? <p role="status">{`New capture 1 of ${unsaved.length}`}</p> : null}
      {fresh && (open || forEvery || fresh.draft) ? (
        <Editor
          key={fresh.id}
          capture={fresh}
          kinds={open ? evidenceNeeds(open.reason).map((n) => n.kind) : []}
          held={open?.held ?? []}
          inCase={Boolean(open)}
          onSave={(saved, everyDispute) => {
            setForEvery(false);
            void update("captures", saved.id, () => ({
              ...saved,
              caseId: everyDispute || !open ? null : open.id,
            }));
          }}
          onDiscard={() => {
            setForEvery(false);
            void remove("captures", fresh.id);
          }}
          onLarger={(draft) =>
            void update("captures", fresh.id, (row) => row && { ...row, draft }).then(() =>
              chrome.tabs.create({ url: "panel.html" }),
            )
          }
        />
      ) : adding ? (
        <NewDispute onDone={() => setAdding(false)} />
      ) : (
        <>
          <p className="fx-quiet">
            {fresh
              ? "Which dispute is this page for?"
              : "Open the page that shows your evidence, then click the Foxhound icon in the Chrome toolbar."}
          </p>
          {cases.length ? (
            <Field label="Dispute">
              {(p) => (
                <Select
                  {...p}
                  value={open?.id ?? ""}
                  onChange={(e) => void setState({ activeCase: e.currentTarget.value || null })}
                  options={[
                    { value: "", label: "Choose one" },
                    ...cases.map((c) => ({ value: c.id, label: c.label })),
                  ]}
                />
              )}
            </Field>
          ) : null}
          {open ? <OpenCase key={open.id} open={open} captures={captures} /> : null}
          <div className="cap-cluster" data-gap="3">
            {fresh ? (
              <Button size="sm" onClick={() => setForEvery(true)}>
                Every dispute
              </Button>
            ) : null}
            <Button
              size="sm"
              variant={open?.url ? "quiet" : undefined}
              onClick={() => setAdding(true)}
            >
              Add a Stripe dispute
            </Button>
          </div>
          {library.length ? (
            <Panel title="Kept for every dispute" size="sm">
              <CaptureList captures={library} caseId={null} />
            </Panel>
          ) : null}
        </>
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
