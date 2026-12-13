import { useState } from "react";
import { CopyButton } from "capsomer/react/copy";
import { TextField } from "capsomer/react/field";

import { CATEGORY_LABEL, CATEGORY_ORDER } from "~/lib/decline-codes/codes";
import {
  DUNNING_TONE_LABEL,
  DUNNING_TONES,
  dunningInputFromForm,
  dunningSequence,
} from "~/lib/tools/dunning-sequence";

export function DunningForm() {
  const [input, setInput] = useState({ company: "", tone: "plain", category: "soft" });
  const result = dunningSequence(input);

  return (
    <form
      data-island="dunning-sequence"
      className="cap-stack"
      data-gap="6"
      onInput={(event) => setInput(dunningInputFromForm(new FormData(event.currentTarget)))}
      onSubmit={(event) => event.preventDefault()}
    >
      <TextField
        name="company"
        label="Company name"
        placeholder="Acme"
        autoComplete="organization"
      />
      <SelectField
        name="tone"
        label="Tone"
        defaultValue="plain"
        options={DUNNING_TONES.map((tone) => ({ value: tone, label: DUNNING_TONE_LABEL[tone] }))}
      />
      <SelectField
        name="category"
        label="Decline category"
        defaultValue="soft"
        options={CATEGORY_ORDER.map((category) => ({
          value: category,
          label: CATEGORY_LABEL[category],
        }))}
      />
      <p data-out="note" className="fh-body fh-relaxed fh-soft">
        {result.note} Tokens in brackets stay for you to replace. [update link] is the page where
        the customer enters a card.
      </p>
      <div data-out="emails" className="cap-stack" data-gap="5">
        {result.emails.map((email) => (
          <article key={email.id} data-email className="cap-panel">
            <div className="cap-panel-body cap-stack" data-gap="3">
              <p data-email-when className="fh-mono fh-tiny fh-quiet">
                {email.when}
              </p>
              <h3 data-email-subject className="fh-item-title fh-medium fh-text">
                {email.subject}
              </h3>
              <pre
                id={`dunning-${email.id}`}
                data-email-body
                className="fh-tool-output fh-body fh-text"
              >
                {email.body}
              </pre>
              <CopyButton
                size="sm"
                text={email.body}
                {...{ command: "--copy", commandfor: `dunning-${email.id}` }}
              >
                Copy email
              </CopyButton>
            </div>
          </article>
        ))}
      </div>
    </form>
  );
}

function SelectField({
  name,
  label,
  defaultValue,
  options,
}: {
  name: string;
  label: string;
  defaultValue: string;
  options: { value: string; label: string }[];
}) {
  return (
    <div className="cap-field">
      <label className="cap-field-label" htmlFor={`dunning-${name}`}>
        {label}
      </label>
      <div className="cap-select-wrap" data-cap="select" data-native="">
        <select
          id={`dunning-${name}`}
          className="cap-select"
          name={name}
          defaultValue={defaultValue}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
