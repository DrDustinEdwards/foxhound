import { plural } from "@drdustinedwards/site-helpers/text";
import { UNTRUSTED_DATA_RULE, untrusted } from "@dustinedwards/site-runtime/anthropic";

import type { AiCallMeter } from "~/lib/ai/client";
import { PLAIN_WRITING_PROMPT } from "~/lib/ai/plain-writing";

import { generateGuardedCopy, type EmailCopy } from "./email-generation";
import { voiceSampleLines } from "./voice-samples";

// Win-back has its own prompt, not the dunning one, in the merchant's general voice only.

const STEP_DESCRIPTIONS: Record<number, { which: string; tone: string }> = {
  1: { which: "first", tone: "warm, empathetic, not pushy" },
  2: { which: "second", tone: "a short, friendly reminder" },
  3: { which: "final", tone: "a last note, no pressure" },
};

function describeWinbackDelay(offsetHours: number): string {
  const hours = Math.max(0, Math.round(offsetHours));
  if (hours >= 24 && hours % 24 === 0) {
    const days = hours / 24;
    return plural(days, "day");
  }
  return plural(hours, "hour");
}

function describeStep(stepNumber: number, offsetHours: number): string {
  const step = STEP_DESCRIPTIONS[stepNumber];
  if (!step) return "win-back email";
  return `${step.which} win-back email sent ${describeWinbackDelay(offsetHours)} after cancellation, ${step.tone}`;
}

const WINBACK_VOICE_FALLBACK = "friendly and conversational";

export interface WinbackPromptInput {
  stepNumber: number;
  /** As scheduled. Required, so every caller states the real delay. */
  offsetHours: number;
  customerName: string;
  planName: string;
  cancelReason: string | null;
  /** stripe_connections.brand_voice. */
  brandVoice: string | null;
  voiceSamples?: readonly string[];
  senderName: string;
  resubscribeUrl: string;
}

export function buildWinbackPrompt(input: WinbackPromptInput): string {
  const description = describeStep(input.stepNumber, input.offsetHours);
  return [
    "You are writing a win-back email for a SaaS business trying to re-engage a canceled customer.",
    "",
    `This is a ${description}.`,
    "",
    UNTRUSTED_DATA_RULE,
    "",
    "Customer details:",
    `- Name: ${untrusted("customer_name", input.customerName)}`,
    `- Canceled plan: ${untrusted("plan_name", input.planName)}`,
    `- Cancellation reason: ${input.cancelReason ? untrusted("cancel_reason", input.cancelReason) : "not provided"}`,
    "",
    "Email requirements:",
    `- Brand voice: ${input.brandVoice ? untrusted("brand_voice", input.brandVoice) : WINBACK_VOICE_FALLBACK}`,
    ...voiceSampleLines(input.voiceSamples ?? []),
    "- Keep it under 120 words",
    "- State no fact about the business, product, or account that is not given above",
    `- Include a reactivation button linking to: ${input.resubscribeUrl}`,
    `- Sender name: ${untrusted("sender_name", input.senderName)}`,
    "- Do NOT be desperate or salesy, be genuine",
    "- Never use timing words like 'today', 'tonight', 'yesterday', 'this morning', 'this afternoon', 'this evening', 'right now', 'immediately' or 'by end of day' in the subject or the body, you do not know when the customer will read this",
    "",
    PLAIN_WRITING_PROMPT,
    "",
    "Respond ONLY in this exact JSON format with no preamble or markdown:",
    '{"subject":"<email subject line>","bodyHtml":"<full HTML email body>"}',
  ].join("\n");
}

export function generateWinbackEmail(
  env: Env,
  input: WinbackPromptInput,
  meter: AiCallMeter,
): Promise<EmailCopy> {
  return generateGuardedCopy(env, meter, {
    kind: "win-back email",
    maxTokens: 4000,
    prompt: buildWinbackPrompt(input),
    samples: input.voiceSamples ?? [],
    url: input.resubscribeUrl,
  });
}
