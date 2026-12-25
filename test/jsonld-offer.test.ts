import { describe, expect, it } from "vitest";

import { faqPageJsonLd, softwareApplicationJsonLd } from "~/lib/seo/jsonld";
import { FAQS } from "~/lib/marketing/home-copy";

// No single price is true of the application, so JSON-LD must publish none.

const URL_BASE = "https://foxhoundapp.com";

describe("SoftwareApplication JSON-LD", () => {
  const jsonld = softwareApplicationJsonLd(URL_BASE) as Record<string, unknown>;

  it("publishes no price", () => {
    const offers = jsonld.offers as { price?: string } | undefined;
    expect(offers?.price).toBeUndefined();
  });
});

describe("FAQPage JSON-LD", () => {
  it("carries every home question with the answer the page prints", () => {
    const jsonld = faqPageJsonLd(URL_BASE, "/", FAQS) as {
      mainEntity: { name: string; acceptedAnswer: { text: string } }[];
    };
    expect(jsonld.mainEntity.map((q) => [q.name, q.acceptedAnswer.text])).toEqual(
      FAQS.map((faq) => [faq.question, faq.answer]),
    );
  });
});
