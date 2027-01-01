// The home page's sample emails and the one live request. No server-only imports: the component, island and
// generation route all import it. A stored example is labeled a sample; a failed or over-limit generation shows a
// failure line, never a stored example presented as live.

import { sampleDaySpoken } from "~/lib/marketing/sample-dates";

export type MarketingEmailCategory = "soft" | "network" | "expired" | "fraud";

export const MARKETING_EMAIL_CATEGORIES: MarketingEmailCategory[] = [
  "soft",
  "network",
  "expired",
  "fraud",
];

export const isEmailCategory = (v: unknown): v is MarketingEmailCategory =>
  MARKETING_EMAIL_CATEGORIES.includes(v as MarketingEmailCategory);

export interface MarketingEmailCopy {
  subject: string;
  body: string;
}

/** `null` in parts is where the update-card button goes. */
export interface SampleMail {
  company: string;
  subject: string;
  parts: (string | null)[];
}

export const SAMPLE_COMPANY = "Northbend Maps";
export const SAMPLE_CUSTOMER = "Hannah";
export const SAMPLE_PRICE = "$29.00";
export const WRITING_NOTE = "Writing…";

/** A name's characters only, 40 at most, else the sample. */
export function sampleCompany(input: string): string {
  return (
    input
      .replace(/[^\p{L}\p{N} .,&'-]/gu, "")
      .trim()
      .slice(0, 40) || SAMPLE_COMPANY
  );
}

/** A currency sign and an amount, else the sample. */
export function samplePrice(input: string): string {
  const price = input.trim();
  return /^[$€£]?\d{1,6}([.,]\d{2})?$/.test(price) ? price : SAMPLE_PRICE;
}
export const EXAMPLE_NOTE = "Sample email.";
export const GENERATED_NOTE = "Written by AI just now, for a fictional customer.";
export const FAILED_NOTE = "That one did not work. Try again.";

const EXAMPLES: Record<MarketingEmailCategory, (company: string, price: string) => string[]> = {
  soft: (c, p) => [
    `Your ${c} payment did not go through`,
    `Your ${p} ${c} payment did not go through on ${sampleDaySpoken(-1)}. Sometimes a balance is low for a day.`,
    "We will try the card again in a couple of days. You do not need to do anything. You can switch cards below.",
  ],
  network: (c, p) => [
    `A bank error stopped your ${c} payment`,
    `A processing error between banks stopped your ${p} ${c} payment on ${sampleDaySpoken(-1)}. We tried the card again. It still did not go through.`,
    "Re-entering your card fixes this. You can also use another card below.",
  ],
  expired: (c, p) => [
    `Your card for ${c} expired`,
    `Your ${p} ${c} payment did not go through on ${sampleDaySpoken(-1)}. The card on file expired.`,
    "You can add your new card below. It takes about a minute.",
  ],
  fraud: (c, p) => [
    `Your bank declined your ${c} payment`,
    `Your bank declined your ${p} ${c} payment on ${sampleDaySpoken(-1)} as suspected fraud.`,
    "Call the number on the back of your card to tell them the charge is yours. You can also use a different card below.",
  ],
};

/** Defaults fill in a blank company or price. */
export function exampleMail(
  category: MarketingEmailCategory,
  companyInput = "",
  priceInput = "",
): SampleMail {
  const company = sampleCompany(companyInput);
  const [subject, ...paragraphs] = EXAMPLES[category](company, samplePrice(priceInput));
  return {
    company,
    subject: subject!,
    parts: [`Hi ${SAMPLE_CUSTOMER},`, ...paragraphs, null, `Thanks,\n${company}`],
  };
}

/** Turnstile's widget's field name. */
export const BOT_CHECK_FIELD = "cf-turnstile-response";
const GENERATE_ACTION = "/marketing/generate-email-sample";
const UPDATE_URL = "{{update_url}}";

/** Anything but an email is null, a failed generation. The route writes {{company}} and {{price}}; the visitor's
 *  own, cleaned, are filled in here. */
export async function generateEmailSample(
  category: MarketingEmailCategory,
  company = "",
  price = "",
  botCheck = "",
): Promise<SampleMail | null> {
  let result: Partial<MarketingEmailCopy>;
  try {
    const response = await fetch(GENERATE_ACTION, {
      method: "POST",
      body: new URLSearchParams({ category, [BOT_CHECK_FIELD]: botCheck }),
    });
    result = (await response.json()) as Partial<MarketingEmailCopy>;
  } catch {
    return null;
  }
  if (typeof result.subject !== "string" || typeof result.body !== "string") return null;
  // What the visitor typed goes in here, never into the prompt.
  const named = sampleCompany(company);
  const fill = (text: string) =>
    text.replaceAll("{{company}}", named).replaceAll("{{price}}", samplePrice(price));
  const parts: (string | null)[] = [];
  for (const paragraph of fill(result.body).split(/\n{2,}/)) {
    const text = paragraph.replace(UPDATE_URL, "").trim();
    if (text) parts.push(text);
    if (paragraph.includes(UPDATE_URL)) parts.push(null);
  }
  if (!parts.includes(null)) parts.push(null);
  return { company: named, subject: fill(result.subject), parts };
}
