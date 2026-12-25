import { Segmented } from "capsomer/react/segmented";

import {
  EXAMPLE_NOTE,
  exampleMail,
  type MarketingEmailCategory,
  SAMPLE_COMPANY,
  SAMPLE_PRICE,
} from "~/lib/marketing/email-sample";
import { DECLINE_CATEGORY_LABELS } from "~/lib/recovery/labels";

import "capsomer/button.css";
import "capsomer/field.css";
import "capsomer/segmented.css";

// The home page's sample email, drawn as the message a customer gets: who it is from, the subject, the message and its
// update-card button. The server draws the first example; the email-generator island (islands/email-generator.ts) redraws it
// when the visitor picks a decline type or types their own company and price, and runs the live AI call.

const CATEGORIES: { id: MarketingEmailCategory; tone?: "info" | "warn" | "crit" }[] = [
  { id: "soft", tone: "info" },
  { id: "network", tone: "warn" },
  { id: "expired" },
  { id: "fraud", tone: "crit" },
];

const BUTTON_LABEL = "Update your card";

export function EmailSamples() {
  const mail = exampleMail("soft");
  return (
    <div data-island="email-generator" className="fh-mail">
      <form>
        <Segmented
          legend={<span className="fh-label">Why the payment failed</span>}
          name="decline-type"
          layout="cards"
          value="soft"
          onChange={() => {}}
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
            />
          </label>
          <label className="cap-field">
            <span className="fh-label">Your price</span>
            <input className="cap-input" name="price" placeholder={SAMPLE_PRICE} maxLength={12} />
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
            <p className="fh-caption fh-soft">to Sam</p>
          </div>
        </header>
        <h3 className="fh-body fh-semibold fh-text" data-mail="subject">
          {mail.subject}
        </h3>
        <div className="fh-mail-body fh-copy" data-mail="body" data-button={BUTTON_LABEL}>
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
          {EXAMPLE_NOTE}
        </p>
        <button type="button" className="cap-btn" data-size="sm" data-mail="generate">
          Write a new one with AI
        </button>
      </div>
    </div>
  );
}
