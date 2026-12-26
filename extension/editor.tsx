/// <reference types="chrome" />
import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Button } from "capsomer/react/button";
import { Check, Field } from "capsomer/react/field";
import { Segmented } from "capsomer/react/segmented";
import { Select } from "capsomer/react/select";
import {
  EVIDENCE_FILE_KINDS,
  isEvidenceFileKind,
  type EvidenceFileKind,
} from "~/lib/disputes/evidence-files";
import type { Capture, Draft, Mark } from "./store";

type Tool = Mark["tool"];

const TOOLS: { value: Tool; label: string }[] = [
  { value: "crop", label: "Crop" },
  { value: "box", label: "Box" },
  { value: "cover", label: "Cover" },
];

/** 16 px page text prints at Stripe's 12 points when the picture is at most this many page pixels wide (pages.ts prints it 7.5 inches wide). */
const READABLE_WIDTH = 720;

const clamp = (n: number, max = 1) => Math.min(Math.max(n, 0), max);

/** The picture with its marks drawn in and everything outside the crop gone, so a covered detail is not kept anywhere. */
async function bake(capture: Capture, marks: Mark[]): Promise<Blob> {
  const image = await createImageBitmap(capture.image);
  const crop = marks.find((m) => m.tool === "crop") ?? { x: 0, y: 0, w: 1, h: 1 };
  const left = Math.round(crop.x * image.width);
  const top = Math.round(crop.y * image.height);
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.round(crop.w * image.width)),
    Math.max(1, Math.round(crop.h * image.height)),
  );
  const context = canvas.getContext("2d")!;
  context.translate(-left, -top);
  context.drawImage(image, 0, 0);
  const { width, height } = image;
  image.close();
  for (const m of marks) {
    const box = [m.x * width, m.y * height, m.w * width, m.h * height] as const;
    if (m.tool === "cover") context.fillRect(...box);
    if (m.tool !== "box") continue;
    // Black on white: Stripe's banks may print in black and white.
    context.strokeStyle = "#fff";
    context.lineWidth = 7 * capture.scale;
    context.strokeRect(...box);
    context.strokeStyle = "#000";
    context.lineWidth = 3 * capture.scale;
    context.strokeRect(...box);
  }
  return canvas.convertToBlob({ type: "image/png" });
}

/** A ref that shows a stored picture in an img. */
export function useBlobImage(blob: Blob) {
  return useCallback(
    (img: HTMLImageElement) => {
      const url = URL.createObjectURL(blob);
      img.src = url;
      return () => URL.revokeObjectURL(url);
    },
    [blob],
  );
}

export function Editor({
  capture,
  kinds,
  held,
  inCase,
  onSave,
  onDiscard,
  onLarger,
}: {
  capture: Capture;
  /** The kinds the open dispute needs, listed first. */
  kinds: EvidenceFileKind[];
  /** The kinds it already has in Foxhound, which take no second file. */
  held: EvidenceFileKind[];
  inCase: boolean;
  onSave: (saved: Capture, everyDispute: boolean) => void;
  onDiscard: () => void;
  onLarger: (draft: Draft) => void;
}) {
  const [tool, setTool] = useState<Tool>("crop");
  const [marks, setMarks] = useState<Mark[]>(capture.draft?.marks ?? []);
  const [drawing, setDrawing] = useState<{
    id: number;
    x: number;
    y: number;
    /** The marks as they were, put back when a click draws nothing. */
    before: Mark[];
  } | null>(null);
  const [kind, setKind] = useState(capture.draft?.kind ?? "");
  const [note, setNote] = useState(capture.draft?.note ?? "");
  const [everyDispute, setEveryDispute] = useState(capture.draft?.everyDispute ?? !inCase);
  const [missing, setMissing] = useState(false);
  const nextId = useRef(Math.max(0, ...marks.map((m) => m.id)) + 1);
  const picture = useBlobImage(capture.image);
  const [width, setWidth] = useState(0);

  function add(mark: Omit<Mark, "id" | "tool">) {
    const id = nextId.current++;
    // One crop at a time.
    setMarks((all) => [
      ...all.filter((m) => tool !== "crop" || m.tool !== "crop"),
      { id, tool, ...mark },
    ]);
    return id;
  }

  function point(e: PointerEvent<HTMLElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    return {
      x: clamp((e.clientX - box.left) / box.width),
      y: clamp((e.clientY - box.top) / box.height),
    };
  }

  function move(e: PointerEvent<HTMLElement>) {
    if (!drawing) return;
    const { x, y } = point(e);
    setMarks((all) =>
      all.map((m) =>
        m.id === drawing.id
          ? {
              ...m,
              x: Math.min(x, drawing.x),
              y: Math.min(y, drawing.y),
              w: Math.abs(x - drawing.x),
              h: Math.abs(y - drawing.y),
            }
          : m,
      ),
    );
  }

  /** Arrow keys move a mark, Shift and an arrow key resize it, and Delete removes it. */
  function key(e: KeyboardEvent, mark: Mark) {
    if (e.key === "Delete" || e.key === "Backspace") {
      setMarks((all) => all.filter((m) => m !== mark));
      return;
    }
    const step = {
      ArrowLeft: [-0.01, 0],
      ArrowRight: [0.01, 0],
      ArrowUp: [0, -0.01],
      ArrowDown: [0, 0.01],
    }[e.key];
    if (!step) return;
    e.preventDefault();
    const [dx = 0, dy = 0] = step;
    setMarks((all) =>
      all.map((m) => {
        if (m !== mark) return m;
        return e.shiftKey
          ? {
              ...m,
              w: Math.max(0.01, clamp(m.w + dx, 1 - m.x)),
              h: Math.max(0.01, clamp(m.h + dy, 1 - m.y)),
            }
          : { ...m, x: clamp(m.x + dx, 1 - m.w), y: clamp(m.y + dy, 1 - m.h) };
      }),
    );
  }

  /** One file of each kind: a page for this dispute cannot join one Foxhound has. A page for every dispute can. */
  const taken = (value: string) => !everyDispute && held.some((heldKind) => heldKind === value);
  const crop = marks.find((m) => m.tool === "crop");
  const small = (width * (crop?.w ?? 1)) / capture.scale > READABLE_WIDTH;
  const first = EVIDENCE_FILE_KINDS.filter((k) => kinds.includes(k.value));
  const rest = EVIDENCE_FILE_KINDS.filter((k) => !kinds.includes(k.value));

  return (
    <form
      className="cap-stack"
      data-gap="4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!isEvidenceFileKind(kind) || taken(kind)) return setMissing(true);
        void bake(capture, marks).then((image) =>
          onSave({ ...capture, kind, note: note.trim(), image, draft: undefined }, everyDispute),
        );
      }}
    >
      <div className="cap-cluster" data-gap="3">
        <Segmented
          legend="Tool"
          hideLegend
          size="sm"
          options={TOOLS}
          value={tool}
          onChange={setTool}
        />
        {marks.length ? (
          <Button
            type="button"
            size="sm"
            variant="quiet"
            onClick={() => setMarks((all) => all.slice(0, -1))}
          >
            Undo
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="quiet"
          className="fx-larger"
          onClick={() => onLarger({ marks, kind, note, everyDispute })}
        >
          Open larger
        </Button>
        {/* Drawing takes a pointer; this gives a keyboard a shape to move. */}
        <Button
          type="button"
          size="sm"
          className="fx-keyboard"
          onClick={() => add({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 })}
        >
          Add with the keyboard
        </Button>
      </div>
      <div
        className="fx-picture"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const { x, y } = point(e);
          setDrawing({ id: add({ x, y, w: 0, h: 0 }), x, y, before: marks });
        }}
        onPointerMove={move}
        onPointerUp={() => {
          setDrawing(null);
          const drawn = marks.find((m) => m.id === drawing?.id);
          if (drawing && !(drawn && drawn.w > 0.005 && drawn.h > 0.005)) setMarks(drawing.before);
        }}
        onPointerCancel={() => {
          setDrawing(null);
          if (drawing) setMarks(drawing.before);
        }}
      >
        <img
          ref={picture}
          alt={capture.title || capture.url}
          draggable={false}
          onLoad={(e) => setWidth(e.currentTarget.naturalWidth)}
        />
        {marks.map((m) => (
          <button
            key={m.id}
            type="button"
            aria-label={`${TOOLS.find((t) => t.value === m.tool)!.label}. Arrow keys move it, Shift and arrow keys resize it, and Delete removes it.`}
            className="fx-mark"
            data-tool={m.tool}
            style={{
              left: `${m.x * 100}%`,
              top: `${m.y * 100}%`,
              width: `${m.w * 100}%`,
              height: `${m.h * 100}%`,
            }}
            onKeyDown={(e) => key(e, m)}
          />
        ))}
      </div>
      {small ? (
        <p className="fx-quiet">
          Crop to the part that matters. Text this small is hard to read in print.
        </p>
      ) : null}
      <Field
        label="What this shows"
        error={
          !missing
            ? undefined
            : !kind
              ? "Choose one."
              : taken(kind)
                ? "Foxhound already has this file. Remove it there first."
                : undefined
        }
      >
        {(p) => (
          <Select
            {...p}
            value={kind}
            onChange={(e) => setKind(e.currentTarget.value)}
            options={[
              { value: "", label: "Choose one" },
              ...[...first, ...rest].map(({ value, label }) => ({
                value,
                label: held.includes(value) ? `${label} (in Foxhound)` : label,
                disabled: taken(value),
              })),
            ]}
          />
        )}
      </Field>
      <Field label="Note (optional)">
        {(p) => (
          <textarea
            {...p}
            className="cap-input"
            rows={2}
            maxLength={400}
            value={note}
            onChange={(e) => setNote(e.currentTarget.value)}
          />
        )}
      </Field>
      {inCase ? (
        <Check
          label="Keep for every dispute"
          checked={everyDispute}
          onChange={(e) => setEveryDispute(e.currentTarget.checked)}
        />
      ) : null}
      <div className="cap-cluster" data-gap="3">
        <Button type="submit" variant="primary">
          Save
        </Button>
        <Button type="button" variant="quiet" onClick={onDiscard}>
          Discard
        </Button>
      </div>
    </form>
  );
}
