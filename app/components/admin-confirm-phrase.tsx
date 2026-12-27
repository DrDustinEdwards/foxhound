// The admin's type-to-confirm form body, for the brake and staged changes.

import type { ReactNode } from "react";
import { Field } from "capsomer/react/field";

export function ConfirmPhraseField({
  phrase,
  help,
  children,
}: {
  phrase: string;
  help?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="cap-stack">
      <Field
        label={
          <>
            Type <span className="fh-mono">{phrase}</span> to confirm
          </>
        }
        help={help}
        size="short"
      >
        <input
          name="confirm"
          type="text"
          className="cap-input fh-mono"
          autoComplete="off"
          spellCheck={false}
          required
          placeholder={phrase}
        />
      </Field>
      <div>{children}</div>
    </div>
  );
}
