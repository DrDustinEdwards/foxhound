/// <reference types="chrome" />
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "capsomer/react/button";
import { Field, TextField } from "capsomer/react/field";
import { Panel } from "capsomer/react/panel";
import { Segmented } from "capsomer/react/segmented";
import { Select } from "capsomer/react/select";
import { HOUND_MARK_PATH, HOUND_MARK_VIEWBOX } from "~/lib/brand/hound-mark";
import { EVIDENCE_REASONS, evidenceNeeds } from "~/lib/disputes/evidence-needs";
import { humanizeDisputeReason } from "~/lib/disputes/labels";
import { showDaysLeft } from "./days-left";
import { DeclineCodes } from "./decline-codes";
import { Editor } from "./editor";
import { CaptureList, HOW_TO_CAPTURE, OpenCase } from "./open-case";
import { list, onChange, remove, setState, update, type Tables } from "./store";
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
