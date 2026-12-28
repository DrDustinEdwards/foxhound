/// <reference types="chrome" />
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { formatDate } from "capsomer/behavior/time";
import { Button } from "capsomer/react/button";
import { Field, TextField } from "capsomer/react/field";
import { Panel } from "capsomer/react/panel";
import { Segmented } from "capsomer/react/segmented";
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
import { DEADLINE_URGENT_DAYS, humanizeDisputeReason } from "~/lib/disputes/labels";
import { daysLeft, dueText, showDaysLeft } from "./days-left";
import { DeclineCodes } from "./decline-codes";
import { Editor, useBlobImage } from "./editor";
import { blanksIn, Letter } from "./letter";
import { buildPdfs, MANY_PAGES } from "./pages";
import {
  list,
  onChange,
  read,
  remove,
  setState,
  update,
  type Capture,
  type Case,
  type Tables,
} from "./store";
import "./panel.css";

/** Null until the first read. */
function useRows<N extends keyof Tables>(name: N): Tables[N][] | null {
  const [rows, setRows] = useState<Tables[N][] | null>(null);
  useEffect(() => {
    let latest = 0;
    async function load() {
      const turn = ++latest;
      const found = await list(name);
      // Reads can finish out of order; the last one started has both changes.
      if (turn === latest) setRows(found);
    }
    void load();
    return onChange(name, () => void load());
  }, [name]);
  return rows;
}

/** The reason's kinds, plus any other the merchant saved a page for. */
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

/** A page kept for every dispute is removed only from its own list. */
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
        showRequired={false}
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

const HOW_TO_CAPTURE =
  "Open the page that shows your evidence, then click the Foxhound icon in the Chrome toolbar.";

/** What a stop on the line says to a screen reader. "In Foxhound" also shows. */
const STATE_TEXT = { held: "In Foxhound", got: "Captured", none: "Not added", adding: "Adding" };

function OpenCase({
  open,
  captures,
  onAdd,
}: {
  open: Case;
  captures: Capture[];
  onAdd: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [building, setBuilding] = useState(false);
  const [removing, setRemoving] = useState(false);
  const usable = captures.filter((c) => c.caseId === open.id || c.caseId === null);
  const needs = needsOf(open, captures);
  const ofKind = (kind: EvidenceFileKind) => usable.filter((c) => c.kind === kind);
  const waiting = new Set(open.outbox.map((f) => f.kind));
  const groups = needs
    .filter((n) => !open.held.includes(n.kind) && !waiting.has(n.kind))
    .map((n) => ofKind(n.kind))
    .filter((g) => g.length > 0);

  const refusedOnly =
    groups.length > 0 && groups.every(([c]) => open.refused.some((r) => r.kind === c!.kind));

  async function build() {
    setError(null);
    setBuilding(true);
    const sending = open.outbox.reduce((sum, f) => sum + f.base64.length * 0.75, 0);
    const room = DISPUTE_EVIDENCE_MAX_TOTAL_BYTES - open.used - sending;
    try {
      if (!open.url) {
        // Read again: the letter was saved by the same click that asked for the PDF.
        const letter = (await read("cases", open.id))?.letter?.trim();
        if (letter && blanksIn(letter))
          throw new Error("The cover letter still has blanks. Fill in or delete each bracket.");
        const [pdf] = await buildPdfs([groups.flat()], room, letter);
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

  /** Files the dispute page has not answered for. */
  const stop = () => update("cases", open.id, (row) => (row ? { ...row, outbox: [] } : undefined));

  async function removeCase() {
    await setState({ activeCase: null });
    for (const c of captures.filter((c) => c.caseId === open.id)) await remove("captures", c.id);
    await remove("cases", open.id);
  }

  const edit = (change: Partial<Case>) =>
    update("cases", open.id, (row) => row && { ...row, ...change });

  const days = daysLeft(open);
  const pages = groups.flat().length + (open.url || !open.letter?.trim() ? 0 : 1);
  return (
    <>
      <p className="fx-quiet">
        {[open.amount, humanizeDisputeReason(open.reason)].filter(Boolean).join(" · ")}
      </p>
      {open.url ? null : (
        <TextField
          label="Respond by"
          type="date"
          // Swedish dates are written the way a date field wants them.
          defaultValue={open.deadline ? new Date(open.deadline).toLocaleDateString("sv-SE") : ""}
          onChange={(e) => {
            const day = e.currentTarget.value;
            void edit({ deadline: day ? new Date(`${day}T23:59:59`).toISOString() : null });
          }}
        />
      )}
      {open.deadline ? (
        <div className="cap-cluster" data-gap="3" data-align="center">
          {open.url ? (
            <span className="fx-quiet">
              Respond by {formatDate(open.deadline, { style: "medium", zone: "viewer" })}
            </span>
          ) : null}
          {open.done ? (
            <Status tone="ok">Done</Status>
          ) : days !== null && days > DEADLINE_URGENT_DAYS ? (
            <span className="fx-quiet">{dueText(days)}</span>
          ) : (
            <Status tone="crit">{days === null ? "Deadline passed" : dueText(days)}</Status>
          )}
          <Button size="sm" variant="quiet" onClick={() => void edit({ done: !open.done })}>
            {open.done ? "Not done" : "Mark done"}
          </Button>
        </div>
      ) : null}
      {usable.length ? null : <p className="fx-quiet">{HOW_TO_CAPTURE}</p>}
      <ul className="fx-line">
        {needs.map(({ kind, hint }) => {
          const mine = ofKind(kind);
          const held = open.held.includes(kind);
          const refused = open.refused.find((r) => r.kind === kind);
          const adding = !held && waiting.has(kind);
          const state = held ? "held" : adding ? "adding" : mine.length ? "got" : "none";
          return (
            <li key={kind} data-state={refused ? "refused" : state}>
              <div className="fx-need">
                <h2>{evidenceKindLabel(kind)}</h2>
                {adding ? (
                  <Status tone="muted" running>
                    Adding
                  </Status>
                ) : (
                  <span className={held ? "fx-quiet" : "cap-sr-only"}>{STATE_TEXT[state]}</span>
                )}
              </div>
              {refused ? <p className="fx-refused">{refused.message}</p> : null}
              {!held && !mine.length && hint ? <p className="fx-quiet">{hint}</p> : null}
              <CaptureList captures={mine} caseId={open.id} />
            </li>
          );
        })}
        {open.url ? null : <Letter open={open} />}
      </ul>
      {pages >= MANY_PAGES ? (
        <p role="status">
          This makes {pages} pages. Some disputes allow fewer pages than others. Keep the pages that
          matter most.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="fx-refused">
          {error}
        </p>
      ) : null}
      <div className="cap-cluster" data-gap="3">
        {/* While files are on their way there is nothing else to add. */}
        {waiting.size && !groups.length ? null : (
          <Button
            variant="primary"
            pending={building}
            disabledReason={groups.length ? undefined : "Capture a page first"}
            onClick={() => void build()}
          >
            {open.url ? (refusedOnly ? "Try again" : "Add to dispute") : "Download PDF"}
          </Button>
        )}
        {waiting.size ? (
          <Button variant="quiet" onClick={() => void stop()}>
            Stop adding
          </Button>
        ) : null}
      </div>
      {open.url ? null : (
        <p className="fx-quiet">
          Upload the PDF when you counter the dispute in Stripe.{" "}
          <a href="https://foxhoundapp.com/product/disputes" target="_blank" rel="noreferrer">
            Foxhound
          </a>{" "}
          recovers failed payments and answers disputes.
        </p>
      )}
      <div className="fx-foot cap-cluster" data-gap="3">
        <Button size="sm" variant="quiet" onClick={onAdd}>
          Add a Stripe dispute
        </Button>
        <Button
          size="sm"
          variant="quiet"
          aria-expanded={removing}
          onClick={() => setRemoving(!removing)}
        >
          Remove dispute
        </Button>
      </div>
      {removing ? (
        <div role="group" aria-label="Remove dispute" className="cap-stack" data-gap="3">
          <p>Remove this dispute and its pictures?</p>
          <div className="cap-cluster" data-gap="3">
            <Button size="sm" onClick={() => void removeCase()}>
              Remove
            </Button>
            <Button size="sm" variant="quiet" onClick={() => setRemoving(false)}>
              Keep
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}

function App() {
  const cases = useRows("cases");
  const pictures = useRows("captures");
  const states = useRows("state");
  const [adding, setAdding] = useState(false);
  const [forEvery, setForEvery] = useState(false);
  const [view, setView] = useState("disputes");
  // Chrome may have stopped the service worker, which draws them otherwise.
  useEffect(() => void showDaysLeft(), [cases]);
  if (!cases || !pictures || !states) return null;
  const captures = [...pictures].sort((a, b) => a.takenAt - b.takenAt);
  const notice = states[0]?.notice;
  const open = cases.find((c) => c.id === states[0]?.activeCase);
  const unsaved = captures.filter((c) => c.kind === null);
  const fresh = unsaved[0];
  const library = captures.filter((c) => c.kind !== null && c.caseId === null);

  return (
    <main className="cap-stack" data-gap="5">
      <header className="fx-head">
        <svg viewBox={HOUND_MARK_VIEWBOX} aria-hidden="true">
          <path fillRule="evenodd" d={HOUND_MARK_PATH} />
        </svg>
        <h1>
          fo<span>x</span>hound
        </h1>
        {/* A new capture takes the panel. */}
        {fresh ? null : (
          <Segmented
            legend="Show"
            hideLegend
            size="sm"
            options={[
              { value: "disputes", label: "Disputes" },
              { value: "codes", label: "Decline codes" },
            ]}
            value={view}
            onChange={setView}
          />
        )}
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
      ) : view === "codes" && !fresh ? (
        <DeclineCodes />
      ) : adding ? (
        <NewDispute onDone={() => setAdding(false)} />
      ) : (
        <>
          {fresh ? <CaptureList captures={[fresh]} caseId={fresh.caseId} /> : null}
          {fresh || cases.length ? null : (
            <ol className="fx-steps cap-stack" data-gap="4">
              <li>
                <h2>Choose the dispute</h2>
                <p className="fx-quiet">
                  Click Capture evidence on a dispute in Foxhound, or add a Stripe dispute here.
                </p>
              </li>
              <li>
                <h2>Capture the pages</h2>
                <p className="fx-quiet">{HOW_TO_CAPTURE}</p>
              </li>
              <li>
                <h2>Send the pages</h2>
                <p className="fx-quiet">
                  Add them to the dispute in Foxhound, or download one PDF for Stripe.
                </p>
              </li>
            </ol>
          )}
          {cases.length ? (
            <Field label={fresh ? "Which dispute is this page for?" : "Dispute"}>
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
          {open ? (
            <OpenCase key={open.id} open={open} captures={captures} onAdd={() => setAdding(true)} />
          ) : (
            <div className="cap-cluster" data-gap="3">
              {fresh ? (
                <Button size="sm" onClick={() => setForEvery(true)}>
                  Keep for every dispute
                </Button>
              ) : null}
              <Button
                size="sm"
                variant={fresh ? "quiet" : undefined}
                onClick={() => setAdding(true)}
              >
                Add a Stripe dispute
              </Button>
            </div>
          )}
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
