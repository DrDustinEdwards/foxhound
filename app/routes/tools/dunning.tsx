/* jscpd:ignore-start -- same form imports as the rebuttal page; the email sequence below is not copied */
import { useState } from "react";
import { CopyButton } from "capsomer/react/copy";
import { Field, TextField } from "capsomer/react/field";
import { Link } from "capsomer/react/link";
import { NativeSelect } from "capsomer/react/select-native";

import {
  ToolFollowup,
  ToolHeader,
  toolHeaders,
  toolLoader,
  toolMeta,
} from "~/components/tool-frame";
/* jscpd:ignore-end */
import { CATEGORY_LABEL, CATEGORY_ORDER } from "~/lib/decline-codes/codes";
import { requireTool } from "~/lib/marketing/tools/catalog";
import { DUNNING_TONES, dunningSequence } from "~/lib/marketing/tools/dunning";

import type { Route } from "./+types/dunning";

const PAGE = requireTool("/tools/dunning-emails");

export function meta({ loaderData }: Route.MetaArgs) {
  return toolMeta(loaderData, PAGE);
}

export const loader = toolLoader;

export default function DunningSequenceTool() {
  const [company, setCompany] = useState("");
  const [tone, setTone] = useState<string>(DUNNING_TONES[0].id);
  const [category, setCategory] = useState<string>(CATEGORY_ORDER[0]);
  const sequence = dunningSequence({ company, tone, category });

  return (
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <ToolHeader
        title={PAGE.title}
        subtext="Pick a company name, a tone, and the same decline categories Foxhound uses on the decline code pages. Copy a short sequence. These are templates, not a model, and nothing is emailed."
      />
      <div className="fh-mk-body fh-mk-body-wide">
        <div data-island="dunning-sequence" className="cap-stack" data-gap="8">
          <form
            className="cap-stack fh-mk-measure"
            data-gap="5"
            onSubmit={(event) => event.preventDefault()}
          >
            <TextField
              name="company"
              label="Company name"
              value={company}
              onChange={(event) => setCompany(event.target.value)}
              autoComplete="organization"
              placeholder="Acme"
            />
            <Field label="Tone" id="dunning-tone">
              {(props) => (
                <NativeSelect
                  {...props}
                  name="tone"
                  value={tone}
                  onChange={(event) => setTone(event.target.value)}
                  options={DUNNING_TONES.map((item) => ({ value: item.id, label: item.label }))}
                />
              )}
            </Field>
            <Field label="Decline category" id="dunning-category">
              {(props) => (
                <NativeSelect
                  {...props}
                  name="category"
                  value={category}
                  onChange={(event) => setCategory(event.target.value)}
                  options={CATEGORY_ORDER.map((item) => ({
                    value: item,
                    label: CATEGORY_LABEL[item],
                  }))}
                />
              )}
            </Field>
          </form>

          <p data-dunning-intro className="fh-body fh-relaxed fh-soft">
            {sequence.intro}
          </p>
          <p className="fh-small fh-soft">
            Replace [card update link] with your own card-update page before you send these. The
            categories match <Link to="/decline-codes">the decline code library</Link>.
          </p>

          <div className="cap-stack" data-gap="5">
            {[0, 1, 2].map((index) => {
              const email = sequence.emails[index];
              return (
                <article
                  key={index}
                  data-dunning-slot={index}
                  hidden={email == null}
                  className="cap-panel"
                >
                  <div className="cap-panel-body">
                    <div className="cap-stack" data-gap="4">
                      <div className="cap-cluster" data-gap="3" data-align="center">
                        <h2 data-dunning-label className="fh-subhead fh-medium fh-text">
                          {email?.label ?? `Email ${index + 1}`}
                        </h2>
                        <CopyButton
                          size="sm"
                          variant="secondary"
                          text={email?.text ?? ""}
                          {...(index === 0 ? { "data-island": "copy" } : {})}
                          {...{ command: "--copy", commandfor: `dunning-email-${index}` }}
                        >
                          Copy email
                        </CopyButton>
                      </div>
                      <pre
                        id={`dunning-email-${index}`}
                        data-dunning-body
                        className="fh-tool-pre fh-small fh-relaxed fh-text"
                      >
                        {email?.text ?? ""}
                      </pre>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          <ToolFollowup
            title="Foxhound writes the emails it sends"
            body="These templates are for you to edit. Foxhound's recovery product drafts what it sends in your brand voice, from the failed payment, and it retries a card only when that decline category can be retried."
            actionHref="/product/recovery"
            actionLabel="See Recovery"
            more={
              <>
                More on the sequence itself:{" "}
                <Link to="/blog/dunning-email-sequence">how a dunning email sequence is built</Link>
                .
              </>
            }
          />
        </div>
      </div>
    </div>
  );
}

export const headers = toolHeaders;
