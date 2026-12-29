import { CopyButton } from "capsomer/react/copy";
import { Panel } from "capsomer/react/panel";
import { ButtonLink } from "capsomer/react/link";
import { SecretReveal } from "capsomer/react/secret-reveal";
import "capsomer/copy.css";
import "capsomer/secret-reveal.css";

/** A new key or signing secret, shown once, in Capsomer's SecretReveal, with Capsomer's CopyButton beside the Done link. */
export function NewApiKey({
  rawKey,
  title = "Your New API Key",
  noun = "key",
}: {
  rawKey: string;
  title?: string;
  noun?: string;
}) {
  return (
    <Panel>
      <SecretReveal
        title={title}
        secret={rawKey}
        note={`This ${noun} will not be shown again. Copy it now and store it somewhere safe.`}
        copy={
          <div className="cap-cluster" data-gap="4">
            <CopyButton text={rawKey} variant="default">
              Copy {noun}
            </CopyButton>
            <ButtonLink to="?" variant="quiet">
              Done
            </ButtonLink>
          </div>
        }
      />
    </Panel>
  );
}
