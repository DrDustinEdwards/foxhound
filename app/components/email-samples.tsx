import { Segmented } from "capsomer/react/segmented";
import { useRef, useState } from "react";

import {
  EXAMPLE_NOTE,
  exampleMail,
  FAILED_NOTE,
  GENERATED_NOTE,
  generateEmailSample,
  isEmailCategory,
  type MarketingEmailCategory,
  SAMPLE_COMPANY,
  SAMPLE_CUSTOMER,
  SAMPLE_PRICE,
  type SampleMail,
  WRITING_NOTE,
} from "~/lib/marketing/email-sample";
import { botCheckToken } from "~/lib/marketing/email-sample-check";
import { DECLINE_CATEGORY_LABELS } from "~/lib/recovery/labels";

import "capsomer/button.css";
import "capsomer/field.css";
import "capsomer/segmented.css";

// The home page's sample email, drawn as the message a customer gets: who it is from, the subject, the message and its
// update-card button. Picking a decline type or typing a company and price redraws the stored example, and the button asks
// for one written by AI. A signed-in visitor's page hydrates and this component does that itself; on a page that does not
// hydrate the email-generator island (islands/email-generator.ts) does the same on this markup.

const CATEGORIES: { id: MarketingEmailCategory; tone?: "info" | "warn" | "crit" }[] = [
  { id: "soft", tone: "info" },
  { id: "network", tone: "warn" },
  { id: "expired" },
  { id: "fraud", tone: "crit" },
];

const BUTTON_LABEL = "Update your card";

export function EmailSamples({ botCheckKey }: { botCheckKey: string | null }) {
  const [type, setType] = useState<MarketingEmailCategory>("soft");
  const [company, setCompany] = useState("");
  const [price, setPrice] = useState("");
  // The AI's email and its note stand until the visitor changes the type, the company or the price.
  const [written, setWritten] = useState<{ mail?: SampleMail; note: string } | null>(null);
  // A newer request wins: a slower earlier answer, or one the visitor has since typed past, is dropped.
  const call = useRef(0);
  const check = useRef<HTMLDivElement>(null);
  const change = <T,>(set: (value: T) => void, value: T) => {
    call.current++;
    setWritten(null);
    set(value);
  };
  const busy = written?.note === WRITING_NOTE;
  const generate = () => {
    if (busy) return;
    const mine = ++call.current;
    setWritten({ note: WRITING_NOTE });
    void botCheckToken(check.current, botCheckKey ?? undefined)
      .then((token) => generateEmailSample(type, company, price, token))
      .then((generated) => {
        if (mine !== call.current) return;
        setWritten(generated ? { mail: generated, note: GENERATED_NOTE } : { note: FAILED_NOTE });
      });
  };
  const mail = written?.mail ?? exampleMail(type, company, price);
  return (
    <div
      data-island="email-generator"
      className="fh-mail"
      data-bot-check={botCheckKey ?? undefined}
    >
      <form onSubmit={(e) => e.preventDefault()}>
        <Segmented
          legend={<span className="fh-label">Why the payment failed</span>}
          name="decline-type"
          layout="cards"
          value={type}
          onChange={(value) => change(setType, isEmailCategory(value) ? value : "soft")}
          options={CATEGORIES.map((c) => ({
            value: c.id,
            tone: c.tone,
            label: (
              <span className="fh-line fh-caption fh-medium">{DECLINE_CATEGORY_LABELS[c.id]}</span>
            ),
          }))}
        />
        <div className="fh-mail-fields">
          <label className="cap-field">
            <span className="fh-label">Your company</span>
            <input
              className="cap-input"
              name="company"
              placeholder={SAMPLE_COMPANY}
              maxLength={30}
              value={company}
              onChange={(e) => change(setCompany, e.target.value)}
            />
          </label>
          <label className="cap-field">
            <span className="fh-label">Your price</span>
            <input
              className="cap-input"
              name="price"
              placeholder={SAMPLE_PRICE}
              maxLength={12}
              value={price}
              onChange={(e) => change(setPrice, e.target.value)}
            />
          </label>
        </div>
      </form>
      <article className="fh-mail-msg" aria-live="polite">
        <header>
          <span className="fh-mail-avatar" data-mail="initial" aria-hidden="true">
            {mail.company.charAt(0).toUpperCase()}
          </span>
          <div>
            <p className="fh-small fh-semibold fh-text" data-mail="from">
              {mail.company} Billing
            </p>
            <p className="fh-caption fh-soft">to {SAMPLE_CUSTOMER}</p>
          </div>
        </header>
        <h3 className="fh-body fh-semibold fh-text" data-mail="subject">
          {mail.subject}
        </h3>
        <div
          // A new key redraws the body, which replays its fade: a new type or a new AI email, never a keystroke.
          key={`${type}:${written?.mail?.subject ?? ""}`}
          className="fh-mail-body fh-copy"
          data-mail="body"
          data-button={BUTTON_LABEL}
        >
          {mail.parts.map((part, i) =>
            part === null ? (
              <span key={i} className="fh-mail-button fh-small fh-semibold">
                {BUTTON_LABEL}
              </span>
            ) : (
              <p key={i}>{part}</p>
            ),
          )}
        </div>
      </article>
      <div className="fh-mail-foot">
        <p className="fh-caption fh-quiet" data-mail="note">
          {written?.note ?? EXAMPLE_NOTE}
        </p>
        <button
          type="button"
          className="cap-btn"
          data-size="sm"
          data-mail="generate"
          aria-busy={busy || undefined}
          onClick={generate}
        >
          Generate custom email
        </button>
      </div>
      <div ref={check} data-mail="check" />
    </div>
  );
}
