// The home page's sample emails, their shapes and the one live request. No server-only imports, so the component, its island and
// the server generation route can all import it. Each decline type shows a stored example with the visitor's own company name and
// price in it, labeled as a sample; the button writes a new one with AI. A failed generation or an over-limit visitor sees a
// failure line, never a stored example presented as live.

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

/** An email as the page draws it: its subject, then its paragraphs in order, with `null` where the update-card button goes. */
export interface SampleMail {
  company: string;
  subject: string;
  parts: (string | null)[];
}

export const SAMPLE_COMPANY = "Acme";
export const SAMPLE_PRICE = "$29.00";
export const WRITING_NOTE = "Writing…";

/** A visitor's company as the page may show it: a name's characters only, 40 at most, or the sample. */
export function sampleCompany(input: string): string {
  return (
    input
      .replace(/[^\p{L}\p{N} .,&'-]/gu, "")
      .trim()
      .slice(0, 40) || SAMPLE_COMPANY
  );
}

/** A visitor's price the same way: a currency sign and an amount, or the sample. */
export function samplePrice(input: string): string {
  const price = input.trim();
  return /^[$€£]?\d{1,6}([.,]\d{2})?$/.test(price) ? price : SAMPLE_PRICE;
}
export const EXAMPLE_NOTE = "A sample for a fictional customer.";
export const GENERATED_NOTE = "Written by AI just now, for a fictional customer.";
export const FAILED_NOTE = "That one didn't work. Try again.";

const EXAMPLES: Record<MarketingEmailCategory, (company: string, price: string) => string[]> = {
  soft: (c, p) => [
    `Your ${c} payment didn't go through`,
    `Your card was declined for your ${p} ${c} subscription on December 12. That usually means the account was short that day, and it often clears on its own.`,
    "We'll try the card again in a couple of days, so you don't need to do anything. If you'd rather use a different card, you can change it here.",
  ],
  network: (c, p) => [
    `We couldn't process your ${c} payment`,
    `Your ${p} ${c} payment on December 12 hit a processing error between the banks. We have tried it again since and it still hasn't gone through.`,
    "The quickest fix is to enter your card again, or use a different one.",
  ],
  expired: (c, p) => [
    `The card on your ${c} account has expired`,
    `Your ${p} ${c} payment on December 12 was declined because the card we have for you has expired.`,
    "It takes about a minute to add the new one.",
  ],
  fraud: (c, p) => [
    `Your bank declined your ${c} payment`,
    `Your bank declined your ${p} ${c} payment on December 12. Banks sometimes block a charge they don't recognize, even when it really is you.`,
    "If you call the number on the back of your card and tell them the charge is yours, they can clear it. You can also use a different card.",
  ],
};

/** The stored example for a decline type, with the visitor's company and price in it (the defaults when either is blank). */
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
    parts: ["Hi Sam,", ...paragraphs, null, `Thanks,\n${company}`],
  };
}

/** The form field Turnstile's own widget uses for its token. */
export const BOT_CHECK_FIELD = "cf-turnstile-response";
const GENERATE_ACTION = "/marketing/generate-email-sample";
const UPDATE_URL = "{{update_url}}";

/** Runs the generation route for a decline type. Anything but an email (the route's { error: true }, a network failure, a non-JSON
 *  body) is null, a failed generation. The email's update link becomes the page's button, placed after the paragraph that held it. The route writes {{company}} and {{price}};
 *  the visitor's own, cleaned, are filled in here. */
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
  // The model wrote {{company}} and {{price}}; what the visitor typed goes in here, never into the prompt.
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
