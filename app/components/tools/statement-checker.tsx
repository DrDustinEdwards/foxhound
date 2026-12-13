import { useState } from "react";
import { TextField } from "capsomer/react/field";

import {
  checkStatementDescriptor,
  descriptorInputFromForm,
  type DescriptorCheck,
  type DescriptorInput,
} from "~/lib/tools/statement-descriptor";

const DEFAULT_INPUT: DescriptorInput = { descriptor: "ACME INC", prefix: "", suffix: "" };

function summary(result: { ok: boolean; checks: DescriptorCheck[] }): string {
  if (result.ok) return "Passes the Stripe rules on this line.";
  const failed = result.checks.filter((c) => !c.pass).length;
  return failed === 1
    ? "Fails 1 Stripe rule on this line."
    : `Fails ${failed} Stripe rules on this line.`;
}

export function StatementChecker() {
  const [input, setInput] = useState(DEFAULT_INPUT);
  const result = checkStatementDescriptor(input);

  return (
    <form
      data-island="statement-descriptor"
      className="cap-stack"
      data-gap="6"
      onInput={(event) => setInput(descriptorInputFromForm(new FormData(event.currentTarget)))}
      onSubmit={(event) => event.preventDefault()}
    >
      <TextField
        name="descriptor"
        label="Statement descriptor"
        defaultValue={DEFAULT_INPUT.descriptor}
        autoComplete="off"
        spellCheck={false}
        help="The static descriptor on the account. 5 to 22 characters."
      />
      <TextField
        name="prefix"
        label="Shortened prefix"
        defaultValue=""
        autoComplete="off"
        spellCheck={false}
        help="Optional. 2 to 10 characters. Card charges use this instead of cutting the descriptor to 10."
      />
      <TextField
        name="suffix"
        label="Dynamic suffix"
        defaultValue=""
        autoComplete="off"
        spellCheck={false}
        help="Optional. Stripe joins it as prefix, an asterisk, a space, then the suffix."
      />

      <div className="cap-panel" aria-label="Card statement preview">
        <div className="cap-panel-body">
          <div className="fh-mono fh-tiny fh-quiet">Sample card statement</div>
          <div className="fh-tool-statement-row">
            <span data-out="preview" className="fh-mono fh-medium fh-text">
              {result.preview}
            </span>
            <span className="fh-mono fh-quiet">Sample</span>
          </div>
          <p data-out="note" className="fh-mt-3 fh-small fh-soft">
            {result.previewNote}
          </p>
        </div>
      </div>

      <div>
        <h2 className="fh-mb-3 fh-subhead fh-medium fh-text">Stripe rules</h2>
        <p data-out="summary" className="fh-mb-4 fh-body fh-soft" role="status">
          {summary(result)}
        </p>
        <ul data-out="checks" className="cap-stack" data-gap="0">
          {result.checks.map((check) => (
            <CheckRow key={check.id} check={check} />
          ))}
        </ul>
      </div>

      <div>
        <h2 className="fh-mb-3 fh-subhead fh-medium fh-text">Recognizability</h2>
        <ul data-out="tips" className="fh-contact-list">
          {result.tips.map((tip) => (
            <li key={tip}>{tip}</li>
          ))}
        </ul>
      </div>
    </form>
  );
}

function CheckRow({ check }: { check: DescriptorCheck }) {
  return (
    <li data-rule={check.id} className="fh-tool-check">
      <span
        className={check.pass ? "fh-success fh-small fh-medium" : "fh-error fh-small fh-medium"}
      >
        {check.pass ? "Pass" : "Fail"}
      </span>
      <div>
        <div className="fh-small fh-medium fh-text">{check.label}</div>
        <div className="fh-small fh-soft">{check.detail}</div>
      </div>
    </li>
  );
}
