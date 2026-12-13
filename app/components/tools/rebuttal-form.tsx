import { useState } from "react";
import { CopyButton } from "capsomer/react/copy";
import { TextField } from "capsomer/react/field";

import {
  EMPTY_LETTER_INPUT,
  extraFieldsFor,
  letterInputFromForm,
  REBUTTAL_REASON_LABEL,
  REBUTTAL_REASONS,
  rebuttalLetter,
  type LetterInput,
} from "~/lib/tools/rebuttal-letter";

const LETTER_ID = "rebuttal-letter";

const CHOICE: Partial<
  Record<keyof LetterInput, { label: string; options: { value: string; label: string }[] }>
> = {
  cardCheck: {
    label: "Address and security code",
    options: [
      { value: "", label: "Not sure yet" },
      { value: "matched", label: "Both matched" },
      { value: "unmatched", label: "One or both did not match" },
    ],
  },
  cancelReceived: {
    label: "Cancellation before the charge",
    options: [
      { value: "", label: "Not sure yet" },
      { value: "no", label: "No cancellation was received" },
      { value: "yes", label: "A cancellation was received" },
    ],
  },
  delivery: {
    label: "How the product was supplied",
    options: [
      { value: "", label: "Not sure yet" },
      { value: "digital", label: "Digital" },
      { value: "physical", label: "Shipped" },
    ],
  },
  refundState: {
    label: "Credit",
    options: [
      { value: "", label: "Not sure yet" },
      { value: "issued", label: "A credit was issued" },
      { value: "refused", label: "A credit was refused" },
      { value: "not_due", label: "No credit was due" },
    ],
  },
};

const TEXT: Partial<Record<keyof LetterInput, { label: string; placeholder: string }>> = {
  tracking: { label: "Tracking number", placeholder: "1Z999" },
  accessDate: { label: "Date of access", placeholder: "March 2, 2026" },
  otherCharge: { label: "The other charge id", placeholder: "ch_123" },
  priorCharges: { label: "Earlier successful charges", placeholder: "4" },
  detail: { label: "One fact you can document", placeholder: "Optional" },
};

export function RebuttalForm() {
  const [input, setInput] = useState(EMPTY_LETTER_INPUT);
  const result = rebuttalLetter(input);
  const shown = new Set(extraFieldsFor(input.reason));

  return (
    <form
      data-island="rebuttal-letter"
      className="cap-stack"
      data-gap="6"
      onInput={(event) => setInput(letterInputFromForm(new FormData(event.currentTarget)))}
      onSubmit={(event) => event.preventDefault()}
    >
      <ChoiceField
        name="reason"
        label="Dispute reason"
        value={EMPTY_LETTER_INPUT.reason}
        options={REBUTTAL_REASONS.map((id) => ({ value: id, label: REBUTTAL_REASON_LABEL[id] }))}
      />
      <div className="fh-mk-grid-2">
        <TextField
          name="company"
          label="Company name"
          placeholder="Acme"
          autoComplete="organization"
        />
        <TextField name="product" label="Product" placeholder="Pro plan" />
        <TextField
          name="customer"
          label="Customer name"
          placeholder="Jane Bird"
          autoComplete="name"
        />
        <TextField name="amount" label="Amount" placeholder="$49.00" />
        <TextField name="chargeDate" label="Charge date" placeholder="March 15, 2026" />
        <TextField name="reference" label="Invoice or subscription id" placeholder="in_123" />
      </div>
      {extraControls(shown)}

      <div className="cap-stack" data-gap="3">
        <div className="cap-cluster" data-align="center" data-gap="4">
          <h2 className="fh-subhead fh-medium fh-text">Letter</h2>
          <CopyButton
            size="sm"
            text={result.letter}
            {...{ command: "--copy", commandfor: LETTER_ID }}
          >
            Copy letter
          </CopyButton>
        </div>
        <pre id={LETTER_ID} data-out="letter" className="fh-tool-output fh-body fh-text">
          {result.letter}
        </pre>
        <p className="fh-small fh-soft">
          Brackets are blanks. Replace them with records you have. Leave a blank out rather than
          inventing a date or a match.
        </p>
      </div>

      <div>
        <h2 className="fh-mb-3 fh-subhead fh-medium fh-text">Stripe evidence fields</h2>
        <ul data-out="evidence" className="fh-contact-list">
          {result.evidence.map((item) => (
            <li key={item.field}>
              <code className="fh-mono">{item.field}</code> {item.hint}
            </li>
          ))}
        </ul>
        <p className="fh-mt-3 fh-small fh-soft">
          Stripe also takes files for a receipt, service documentation, shipping documentation,
          customer communication, and an uncategorized file. Attach only the file that the letter
          cites.
        </p>
      </div>
    </form>
  );
}

function extraControls(shown: Set<keyof LetterInput>) {
  const names = Object.keys({ ...CHOICE, ...TEXT }) as (keyof LetterInput)[];
  return names.map((name) => {
    const choice = CHOICE[name];
    const text = TEXT[name];
    return (
      <div key={name} data-extra={name} hidden={!shown.has(name)}>
        {choice ? (
          <ChoiceField name={name} label={choice.label} value="" options={choice.options} />
        ) : text ? (
          <TextField name={name} label={text.label} placeholder={text.placeholder} />
        ) : null}
      </div>
    );
  });
}

function ChoiceField({
  name,
  label,
  value,
  options,
}: {
  name: string;
  label: string;
  value: string;
  options: { value: string; label: string }[];
}) {
  return (
    <div className="cap-field">
      <label className="cap-field-label" htmlFor={`rebuttal-${name}`}>
        {label}
      </label>
      <div className="cap-select-wrap" data-cap="select" data-native="">
        <select id={`rebuttal-${name}`} className="cap-select" name={name} defaultValue={value}>
          {options.map((option) => (
            <option key={option.value || "empty"} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
