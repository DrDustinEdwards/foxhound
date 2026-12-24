import { Icon, iconArrowRight } from "capsomer/react/icons";
import { useState } from "react";
import { AiSample, type AiSampleResult } from "capsomer/react/ai-sample";
import { Segmented } from "capsomer/react/segmented";

import { generateEmailSample, type MarketingEmailCategory } from "~/lib/marketing/email-sample";

import "capsomer/ai-sample.css";
import "capsomer/button.css";
import "capsomer/segmented.css";

// The home page's live email generator on Capsomer's AI sample: a decline type picker, a generate
// button and the output or a failure line. On a page that does not hydrate, the email-generator
// island (islands/email-generator.ts) runs the same markup through capsomer/behavior/ai-sample.
// A failed call or a visitor over the rate limit shows a failure line, never a stored sample passed
// off as one generated just now.

interface CategoryMeta {
  id: MarketingEmailCategory;
  label: string;
  tone?: "info" | "warn" | "crit";
}

const CATEGORIES: CategoryMeta[] = [
  { id: "soft", label: "Insufficient funds", tone: "info" },
  { id: "network", label: "Processing failure", tone: "warn" },
  { id: "expired", label: "Card needs updating" },
  { id: "fraud", label: "Bank flagged the charge", tone: "crit" },
];

/** What the page shows before the visitor generates one: a fixed example, labeled as one, so it is never taken for an email written just now. */
const EXAMPLE: AiSampleResult = {
  fields: [
    { label: "Subject", value: "Your Acme payment didn't go through" },
    {
      label: "Body",
      value:
        "Hi Sam,\n\nYour card was declined for your $29.00 Acme subscription on December 12. That usually means the account was short that day, and it often clears on its own.\n\nWe'll try the card again in a couple of days, so you don't need to do anything. If you'd rather use a different card, you can change it here:\nhttps://example.com/update-card\n\nThanks,\nAcme",
      mono: true,
    },
  ],
  note: "An example for a fictional customer. Press the button for one written by AI just now.",
};

export function EmailSamples() {
  const [category, setCategory] = useState<MarketingEmailCategory>("soft");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AiSampleResult | null>(EXAMPLE);

  async function generate(data: FormData) {
    setResult(null);
    setBusy(true);
    const next = await generateEmailSample(data);
    setBusy(false);
    setResult(next);
  }

  return (
    <div data-island="email-generator">
      <AiSample
        title="Email generator"
        busy={busy}
        result={result}
        onGenerate={(data) => void generate(data)}
        onChange={() => setResult(null)}
        button={
          <>
            <span className="cap-btn-label">Generate recovery email</span>
            <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine" data-icon="end" />
          </>
        }
      >
        <Segmented
          legend={<span className="fh-label">Decline type</span>}
          name="decline-type"
          layout="cards"
          value={category}
          onChange={setCategory}
          options={CATEGORIES.map((c) => ({
            value: c.id,
            tone: c.tone,
            label: <span className="fh-line fh-caption fh-medium">{c.label}</span>,
          }))}
        />
      </AiSample>
    </div>
  );
}
