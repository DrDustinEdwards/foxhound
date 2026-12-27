// The merchant's own past emails (/settings/brand-voice). Read leniently: a bad row costs the voice, never a send.

import { untrusted } from "@dustinedwards/site-runtime/anthropic";
import { copiedRuns } from "@dustinedwards/site-runtime/prose";
import { hrefsIn } from "~/lib/recovery/update-link";

export const MAX_VOICE_SAMPLES = 5;
/** A long sample is cut, not refused. */
export const VOICE_SAMPLE_MAX_CHARS = 3000;

export function voiceSampleFieldName(i: number): string {
  return `voice_sample_${i + 1}`;
}

export function readVoiceSamples(stored: string | null | undefined): string[] {
  if (!stored) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return cleanVoiceSamples(parsed);
}

function cleanVoiceSamples(samples: readonly unknown[]): string[] {
  return samples
    .filter((s): s is string => typeof s === "string")
    .map((s) => s.trim().slice(0, VOICE_SAMPLE_MAX_CHARS).trim())
    .filter((s) => s.length > 0)
    .slice(0, MAX_VOICE_SAMPLES);
}

/** NULL when every box is empty. */
export function storeVoiceSamples(samples: readonly unknown[]): string | null {
  const clean = cleanVoiceSamples(samples);
  return clean.length > 0 ? JSON.stringify(clean) : null;
}

/** Merchant text, so untrusted data: the model copies how it reads, never what it says or asks. */
export function voiceSampleLines(samples: readonly string[]): string[] {
  if (samples.length === 0) return [];
  return [
    "Emails this business has written itself. Match how they read: their length, greeting, sign-off,",
    "contractions and sentence rhythm. Never copy their facts, offers, names or links.",
    ...samples.map((s, i) => `Sample ${i + 1}: ${untrusted("voice_sample", s)}`),
  ];
}

const URL_IN_TEXT = /https?:\/\/[^\s"'<>]+/gi;
const EMAIL_IN_TEXT = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/** What a draft says that it was never given: a link or address other than `url`, an email address, or eight or
 *  more words copied from a sample. */
export function strayContent(
  bodyHtml: string,
  text: string,
  samples: readonly string[],
  url: string,
): string[] {
  const out: string[] = [];
  for (const href of hrefsIn(bodyHtml)) if (href !== url) out.push(`link ${href}`);
  for (const m of text.matchAll(URL_IN_TEXT)) {
    const address = m[0].replace(/[.,;:!?)]+$/, "");
    if (address !== url) out.push(`address ${address}`);
  }
  for (const m of text.matchAll(EMAIL_IN_TEXT)) out.push(`email address ${m[0]}`);
  for (const run of copiedRuns(text, [...samples])) out.push(`copied "${run}"`);
  return out;
}
