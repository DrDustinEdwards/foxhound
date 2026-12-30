import { describe, expect, it } from "vitest";

import { DECLINE_CATEGORIES } from "~/lib/constants";
import { passesQualityGate } from "~/lib/recovery/email-generation";
import {
  buildTemplateEmail,
  HAND_PAID_COPY,
  ONE_TIME_COPY,
  type TemplateEmailInput,
} from "~/lib/recovery/email-template";

const base: TemplateEmailInput = {
  merchantName: "Teamflow",
  declineCategory: "soft",
  amountFormatted: "$49.00",
  updateUrl: "https://foxhoundapp.com/e/c/tok123",
};

const ALL_CATEGORIES = [...DECLINE_CATEGORIES, "some_future_category"];

describe("the merchant's name is words, never markup", () => {
  it("escapes the name in the body for every category", () => {
    for (const declineCategory of ALL_CATEGORIES) {
      const { bodyHtml } = buildTemplateEmail({
        ...base,
        declineCategory,
        merchantName: "Acme <img src=x>",
      });
      expect(bodyHtml).not.toContain("<img");
      expect(bodyHtml).toContain("Acme &lt;img src=x&gt;");
    }
  });
});

describe("a payment older than the step's words", () => {
  it("names the date it failed on, in copy the gate passes", () => {
    for (const stepType of ["email_day1", "email_day7", "email_day14"]) {
      const copy = buildTemplateEmail({
        ...base,
        stepType,
        unpaidSince: new Date("2026-12-03T23:30:00Z"),
      });
      expect(copy.bodyHtml).toContain("did not go through on December 3 and is still unpaid");
      expect(copy.bodyHtml).not.toMatch(/recent|week/);
      expect(passesQualityGate(copy)).toBe(true);
    }
  });
});

describe("the link", () => {
  it("is one button alone in its paragraph, with a label written as one, whatever the copy", () => {
    const steps = ["email_day1", "email_day3", "email_day7", "email_day14", "email_day30"];
    const inputs = [
      ...[...ALL_CATEGORIES, HAND_PAID_COPY, ONE_TIME_COPY].map((declineCategory) => ({
        ...base,
        declineCategory,
      })),
      ...steps.map((stepType) => ({ ...base, stepType })),
    ];
    for (const input of inputs) {
      const { bodyHtml } = buildTemplateEmail(input);
      expect(bodyHtml.match(/<a /g)).toHaveLength(1);
      expect(bodyHtml).toMatch(/<p><a href="[^"]+">(?:(?:[A-Z][a-z]+|a) ?)+<\/a><\/p>/);
    }
  });
});
