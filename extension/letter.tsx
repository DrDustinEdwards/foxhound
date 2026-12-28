import { useRef, useState } from "react";
import { Button } from "capsomer/react/button";
import { Field } from "capsomer/react/field";
import { EMPTY_LETTER_INPUT, rebuttalLetter } from "~/lib/tools/rebuttal-letter";
import { update, type Case } from "./store";

/** What the merchant still has to fill in, such as [charge date]. */
const BLANK = /\[[^\]]*\]/g;

export const blanksIn = (letter: string): number => letter.match(BLANK)?.length ?? 0;

/** The optional first page of the PDF, the last stop of the evidence line. */
export function Letter({ open }: { open: Case }) {
  /** What the merchant is typing. Otherwise the saved letter, which another window may have changed. */
  const [typing, setTyping] = useState<string>();
  const text = typing ?? open.letter;
  const area = useRef<HTMLTextAreaElement>(null);

  function keep(letter: string | undefined) {
    void update("cases", open.id, (row) => row && { ...row, letter });
  }

  function nextBlank() {
    const field = area.current!;
    const all = [...field.value.matchAll(BLANK)];
    const next = all.find((m) => m.index >= field.selectionEnd) ?? all[0];
    if (!next) return;
    field.focus();
    field.setSelectionRange(next.index, next.index + next[0].length);
  }

  if (text === undefined)
    return (
      <li data-state="none">
        <h2>Cover letter</h2>
        <p className="fx-quiet">
          The optional first page of the PDF. Skip it if you write your reply in Stripe.
        </p>
        <div className="fx-letter">
          <Button
            size="sm"
            onClick={() =>
              keep(rebuttalLetter({ ...EMPTY_LETTER_INPUT, reason: open.reason }).letter)
            }
          >
            Add a cover letter
          </Button>
        </div>
      </li>
    );
  const blanks = blanksIn(text);
  return (
    <li data-state={blanks ? "none" : "got"} className="cap-stack" data-gap="3">
      <Field
        label="Cover letter"
        help={blanks ? "Replace each bracket with a fact, or delete it." : undefined}
      >
        {(p) => (
          <textarea
            {...p}
            ref={area}
            className="cap-input"
            rows={12}
            value={text}
            onChange={(e) => {
              setTyping(e.currentTarget.value);
              keep(e.currentTarget.value);
            }}
            onBlur={() => setTyping(undefined)}
          />
        )}
      </Field>
      <div className="cap-cluster" data-gap="3">
        {blanks ? (
          <Button size="sm" onClick={nextBlank}>
            {blanks === 1 ? "Go to the last blank" : `Next of ${blanks} blanks`}
          </Button>
        ) : null}
        <Button size="sm" variant="quiet" onClick={() => keep(undefined)}>
          Remove letter
        </Button>
      </div>
    </li>
  );
}
