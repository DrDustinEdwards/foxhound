import { askStructured, REWRITE } from "~/lib/ai/client";
import { PLAIN_WRITING_PROMPT, retryStockPhrasing } from "~/lib/ai/plain-writing";
import { MODEL_MARKETING_EMAIL_SAMPLE } from "~/lib/constants";
import { sanitizeCopy } from "~/lib/recovery/email-generation";

import { SAMPLE_CUSTOMER } from "./email-sample";
import type { MarketingEmailCategory, MarketingEmailCopy } from "./email-sample";

// Live generation seam for the home page's public email generator. A public, unauthenticated page: the scenario is a fictional
// customer, with {{company}} and {{price}} left as placeholders the page fills with what the visitor typed, so nothing a visitor
// types reaches the model, not a real merchant's brand voice (unlike generateDunningEmail in app/lib/recovery/email-generation.ts,
// whose sanitizeCopy this reuses). Throws if ANTHROPIC_API_KEY is unset or the call fails; there is no static fallback (the route
// answers { error: true }).

const CATEGORY_REASONS: Record<MarketingEmailCategory, string> = {
  soft: "insufficient funds",
  network: "a processing error from the card network",
  expired: "an expired credit card",
  fraud: "a fraud flag from the customer's bank",
};

const OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    subject: { type: "string" },
    body: { type: "string" },
  },
  required: ["subject", "body"],
} as const;

function buildPrompt(category: MarketingEmailCategory): string {
  return [
    "You are writing a payment recovery email for a subscription company,",
    "the kind a real company sends when a subscription payment fails.",
    "",
    `Customer name: ${SAMPLE_CUSTOMER}`,
    `Failure reason: ${CATEGORY_REASONS[category]}`,
    "Write {{company}} wherever the company's name goes and {{price}} wherever",
    "the monthly price goes, exactly like that. Invent no company or plan name.",
    "Include the link placeholder {{update_url}} on its own line, where the",
    "customer would click to update their card.",
    "",
    "Rules:",
    "- Write like a real person at a small software company, not corporate copy.",
    "- No performative empathy, no apology",
    "  for the payment failing.",
    "- Do not repeat the same idea three different ways.",
    "- Subject: short and specific, no clickbait.",
    "- Body: one or two short paragraphs, under 120 words, signed off with",
    "  {{company}}.",
    "",
    PLAIN_WRITING_PROMPT,
  ].join("\n");
}

export async function generateMarketingEmailSample(
  env: Env,
  category: MarketingEmailCategory,
): Promise<MarketingEmailCopy> {
  if (!env.ANTHROPIC_API_KEY) {
    throw new Error("ANTHROPIC_API_KEY is not set");
  }
  const call = (instruction = ""): Promise<MarketingEmailCopy> =>
    draftSample(env, buildPrompt(category) + instruction, instruction !== "");
  // One retry when the sample reads as machine-written (ai/plain-writing.ts): it is the email a visitor judges Foxhound by.
  return retryStockPhrasing(await call(), (copy) => `${copy.subject}\n\n${copy.body}`, call);
}

async function draftSample(
  env: Env,
  prompt: string,
  rewrite: boolean,
): Promise<MarketingEmailCopy> {
  const result = await askStructured<{ subject: string; body: string }>(
    env,
    { source: "marketing_email_sample", accountId: null },
    {
      model: MODEL_MARKETING_EMAIL_SAMPLE,
      max_tokens: 400,
      thinking: { type: "disabled" },
      // No effort parameter: Haiku rejects it with a 400.
      messages: [{ role: "user", content: prompt }],
    },
    OUTPUT_SCHEMA,
    rewrite ? REWRITE : {},
  );
  if (!result.ok) throw new Error(`marketing email sample generation failed: ${result.kind}`);
  return {
    subject: sanitizeCopy(String(result.value.subject ?? "")),
    body: sanitizeCopy(String(result.value.body ?? "")),
  };
}
