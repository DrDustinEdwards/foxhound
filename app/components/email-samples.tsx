import { Icon, iconArrowRight } from "capsomer/react/icons";
import { markup } from "capsomer/behavior/trusted-html";
import { useState } from "react";
import { AiSample, type AiSampleResult } from "capsomer/react/ai-sample";

import { generateEmailSample, type MarketingEmailCategory } from "~/lib/marketing/email-sample";
import { EMAIL_SAMPLES } from "~/lib/marketing/email-samples";

import "capsomer/ai-sample.css";
import "capsomer/button.css";
import "capsomer/segmented.css";
import { DeclineMark } from "~/components/decline-mark";

// The home page's emails, on Capsomer's AI sample: a decline type picker, that type's sample first email from the demo
// account, and a button that has AI write a new one. The picker is six radios, so the sample changes with no script
// (home.css shows the checked type's); the board and the schedule chart above choose the same radios by their ids. On a
// page that does not hydrate, the email-generator island (islands/email-generator.ts) runs the generation through
// capsomer/behavior/ai-sample. A failed call or a visitor over the rate limit shows a failure line, never a stored
// sample passed off as one generated just now.

/** The id of a decline type's radio is this and the type's key. */
export const DECLINE_PICK_ID = "fh-d-";

export function EmailSamples() {
  const [category, setCategory] = useState<MarketingEmailCategory>("soft");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AiSampleResult | null>(null);

  async function generate(data: FormData) {
    setResult(null);
    setBusy(true);
    const next = await generateEmailSample(data);
    setBusy(false);
    setResult(next);
  }

  return (
    <div className="fh-board fh-mail-set" data-island="email-generator">
      <AiSample
        title="Decline type"
        busy={busy}
        result={result}
        onGenerate={(data) => void generate(data)}
        onChange={() => setResult(null)}
        button={
          <>
            <span className="cap-btn-label">Write a new one with AI</span>
            <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine" data-icon="end" />
          </>
        }
      >
        <fieldset className="cap-seg">
          <legend className="cap-sr-only">Decline type</legend>
          <div className="cap-seg-options" data-layout="cards">
            {EMAIL_SAMPLES.map(({ category: c }) => (
              <label key={c}>
                <input
                  type="radio"
                  id={`${DECLINE_PICK_ID}${c}`}
                  name="decline-type"
                  value={c}
                  checked={category === c}
                  onChange={() => setCategory(c)}
                />{" "}
                <span className="fh-caption fh-medium">
                  <DeclineMark category={c} />
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {EMAIL_SAMPLES.map((sample) => (
          <article key={sample.category} className="fh-mail" data-mail={sample.category}>
            <p className="fh-caption fh-soft">Sample first email, from the demo account</p>
            <h3 className="fh-item-title fh-semibold">{sample.subject}</h3>
            <div
              className="fh-mail-body fh-copy"
              dangerouslySetInnerHTML={markup(sample.bodyHtml)}
            />
          </article>
        ))}
      </AiSample>
    </div>
  );
}
