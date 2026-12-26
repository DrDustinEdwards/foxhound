import { useState } from "react";
import { CopyButton } from "capsomer/react/copy";
import { TextField } from "capsomer/react/field";

import { CATEGORY_LABEL, CATEGORY_ORDER } from "~/lib/decline-codes/codes";
import {
  DUNNING_TONE_LABEL,
  DUNNING_TONES,
  dunningEmailText,
  dunningInputFromForm,
  dunningNoteLine,
  dunningSequence,
} from "~/lib/tools/dunning-sequence";
import { SelectField } from "./tool-parts";

export function DunningForm() {
  const [input, setInput] = useState({ company: "", tone: "plain", category: "soft" });
  const result = dunningSequence(input);

  return (
    <form
      data-island="dunning-sequence"
      className="fh-tool"
      onInput={(event) => setInput(dunningInputFromForm(new FormData(event.currentTarget)))}
      onSubmit={(event) => event.preventDefault()}
    >
      <div className="fh-tool-in cap-stack" data-gap="6">
        <TextField
          name="company"
          label="Company name"
          placeholder="Northbend Maps"
          autoComplete="organization"
        />
        <SelectField
          idPrefix="dunning"
          name="tone"
          label="Tone"
          defaultValue="plain"
          options={DUNNING_TONES.map((tone) => ({ value: tone, label: DUNNING_TONE_LABEL[tone] }))}
        />
        <SelectField
          idPrefix="dunning"
          name="category"
          label="Decline category"
          defaultValue="soft"
          options={CATEGORY_ORDER.map((category) => ({
            value: category,
            label: CATEGORY_LABEL[category],
          }))}
        />
      </div>
      <div className="fh-tool-out cap-stack" data-gap="6">
        <p data-out="note" className="fh-body fh-relaxed fh-soft" role="status">
          {dunningNoteLine(result.note)}
        </p>
        <div data-out="emails" className="cap-stack" data-gap="5">
          {result.emails.map((email) => (
            <article key={email.id} data-email className="cap-panel">
              <div className="cap-panel-body cap-stack" data-gap="3">
                <p data-email-when className="fh-mono fh-tiny fh-quiet">
                  {email.when}
                </p>
                <pre
                  id={`dunning-${email.id}`}
                  data-email-body
                  className="fh-tool-output fh-body fh-text"
                >
                  {dunningEmailText(email)}
                </pre>
                <CopyButton
                  size="sm"
                  text={dunningEmailText(email)}
                  {...{ command: "--copy", commandfor: `dunning-${email.id}` }}
                >
                  Copy email
                </CopyButton>
              </div>
            </article>
          ))}
        </div>
      </div>
    </form>
  );
}
