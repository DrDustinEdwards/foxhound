import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CATEGORY_ORDER, declineCodePath } from "~/lib/decline-codes/codes";
import { isEmailStep, RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";
import {
  declineQueryMatches,
  declineSearchHaystack,
  exactDeclineCode,
} from "~/lib/tools/decline-search";
import { dunningSequence } from "~/lib/tools/dunning-sequence";
import { EMPTY_LETTER_INPUT, rebuttalLetter, REBUTTAL_REASONS } from "~/lib/tools/rebuttal-letter";
import { checkStatementDescriptor } from "~/lib/tools/statement-descriptor";

const EM_DASH = "\u2014";

const STRIPE_EVIDENCE_FIELDS = [
  "access_activity_log",
  "billing_address",
  "cancellation_policy_disclosure",
  "cancellation_rebuttal",
  "customer_communication",
  "customer_email_address",
  "customer_name",
  "customer_purchase_ip",
  "duplicate_charge_explanation",
  "duplicate_charge_id",
  "product_description",
  "refund_policy_disclosure",
  "refund_refusal_explanation",
  "service_date",
  "shipping_address",
  "shipping_carrier",
  "shipping_date",
  "shipping_tracking_number",
  "uncategorized_text",
];

function check(id: string, input: { descriptor?: string; prefix?: string; suffix?: string }) {
  const result = checkStatementDescriptor({
    descriptor: input.descriptor ?? "",
    prefix: input.prefix ?? "",
    suffix: input.suffix ?? "",
  });
  return result.checks.find((item) => item.id === id);
}

describe("statement descriptor checker", () => {
  it("passes a short Latin descriptor with a letter", () => {
    const result = checkStatementDescriptor({ descriptor: "ACME INC", prefix: "", suffix: "" });
    expect(result.ok).toBe(true);
    expect(result.preview).toBe("ACME INC");
    expect(result.checks.every((item) => item.pass)).toBe(true);
  });

  it("fails length, a missing letter, and the disallowed characters", () => {
    expect(check("descriptor-length", { descriptor: "ACME" })?.pass).toBe(false);
    expect(check("descriptor-letter", { descriptor: "12345" })?.pass).toBe(false);
    expect(check("descriptor-chars", { descriptor: "ACME*" })?.pass).toBe(false);
    expect(check("descriptor-chars", { descriptor: "ACME'" })?.pass).toBe(false);
    expect(check("descriptor-chars", { descriptor: 'ACME"' })?.pass).toBe(false);
    expect(check("descriptor-chars", { descriptor: "ACME<" })?.pass).toBe(false);
    expect(check("descriptor-latin", { descriptor: "ACME é" })?.pass).toBe(false);
  });

  it("checks the shortened prefix and whether the suffix fits", () => {
    expect(check("prefix-length", { descriptor: "ACME INC", prefix: "A" })?.pass).toBe(false);
    expect(check("prefix-length", { descriptor: "ACME INC", prefix: "ABCDEFGHIJK" })?.pass).toBe(
      false,
    );
    const fitted = checkStatementDescriptor({
      descriptor: "ACME INC",
      prefix: "RUNCLUB",
      suffix: "OCT MARATHON",
    });
    expect(fitted.preview).toBe("RUNCLUB* OCT MARATHON");
    expect(
      check("complete-length", {
        descriptor: "ACME INC",
        prefix: "RUNCLUB",
        suffix: "OCT MARATHON",
      })?.pass,
    ).toBe(true);
    const cut = checkStatementDescriptor({
      descriptor: "ACME INC",
      prefix: "RUNCLUB",
      suffix: "INV-1234567890",
    });
    expect(
      check("complete-length", {
        descriptor: "ACME INC",
        prefix: "RUNCLUB",
        suffix: "INV-1234567890",
      })?.pass,
    ).toBe(false);
    expect(cut.preview.length).toBeLessThanOrEqual(22);
    expect(
      check("suffix-length", { descriptor: "ACME INC", prefix: "RUNCLUB", suffix: "X".repeat(23) })
        ?.pass,
    ).toBe(false);
  });

  it("uses the descriptor's first 10 characters as the prefix when none is set", () => {
    const result = checkStatementDescriptor({
      descriptor: "ACME SOFTWARE INC",
      prefix: "",
      suffix: "PLAN",
    });
    expect(result.preview.startsWith("ACME SOFTW* ")).toBe(true);
    expect(check("card-prefix", { descriptor: "ACME SOFTWARE INC" })?.pass).toBe(false);
  });

  it("does not use an em dash in any check or tip", () => {
    const result = checkStatementDescriptor({
      descriptor: "PAYMENT",
      prefix: "AB",
      suffix: "PLAN",
    });
    const text = [
      ...result.checks.map((item) => item.detail),
      ...result.tips,
      result.previewNote,
    ].join("\n");
    expect(text).not.toContain(EM_DASH);
  });
});

describe("rebuttal letter templates", () => {
  it("fills a subscription_canceled letter and names only real evidence fields", () => {
    const result = rebuttalLetter({
      ...EMPTY_LETTER_INPUT,
      reason: "subscription_canceled",
      company: "Acme",
      product: "Pro plan",
      amount: "$49.00",
      chargeDate: "March 15, 2026",
      cancelReceived: "no",
    });
    expect(result.letter).toContain("Acme");
    expect(result.letter).toContain("no cancellation request");
    expect(result.letter).toContain("[customer name]");
    expect(result.letter).not.toContain(EM_DASH);
    expect(result.evidence.map((item) => item.field)).toContain("cancellation_rebuttal");
    expect(result.evidence.every((item) => STRIPE_EVIDENCE_FIELDS.includes(item.field))).toBe(true);
  });

  it("covers every listed reason with a letter and uncategorized_text", () => {
    for (const reason of REBUTTAL_REASONS) {
      const result = rebuttalLetter({ ...EMPTY_LETTER_INPUT, reason });
      expect(result.letter.length).toBeGreaterThan(80);
      expect(result.evidence.some((item) => item.field === "uncategorized_text")).toBe(true);
      expect(result.letter).not.toContain(EM_DASH);
    }
  });

  it("does not import the paid dispute drafter", () => {
    const source = readFileSync(join(__dirname, "../app/lib/tools/rebuttal-letter.ts"), "utf8");
    expect(source).not.toMatch(/from ["'][^"']*evidence/);
    expect(source).not.toContain("draftDisputeEvidence(");
    expect(source).not.toContain("askStructured(");
  });
});

describe("dunning sequence templates", () => {
  it("uses the email steps of each decline category, and only those", () => {
    for (const category of CATEGORY_ORDER) {
      const sequence = dunningSequence({ company: "Acme", tone: "plain", category });
      const emails = RECOVERY_SCHEDULES[category].filter((step) => isEmailStep(step.stepType));
      expect(sequence.emails.map((email) => email.id)).toEqual(emails.map((step) => step.stepType));
      expect(sequence.emails.every((email) => email.body.includes("Acme"))).toBe(true);
      expect(sequence.emails.map((email) => email.body).join(" ")).not.toContain(EM_DASH);
    }
  });

  it("sends one email for a revoked authorization and does not ask for the old card", () => {
    const sequence = dunningSequence({ company: "Acme", tone: "warm", category: "revoked" });
    expect(sequence.emails).toHaveLength(1);
    expect(sequence.emails[0]?.body).toContain("no further charge");
    expect(sequence.note.toLowerCase()).toContain("does not");
  });

  it("changes the subject with the tone", () => {
    const plain = dunningSequence({ company: "Acme", tone: "plain", category: "soft" });
    const direct = dunningSequence({ company: "Acme", tone: "direct", category: "soft" });
    expect(plain.emails.at(-1)?.subject).not.toBe(direct.emails.at(-1)?.subject);
  });

  it("does not import the paid email generator", () => {
    const source = readFileSync(join(__dirname, "../app/lib/tools/dunning-sequence.ts"), "utf8");
    expect(source).not.toMatch(/from ["'][^"']*email-generation/);
    expect(source).not.toMatch(/from ["'][^"']*email-template/);
    expect(source).not.toContain("generateDunningEmail(");
  });
});

describe("decline code search", () => {
  const haystack = declineSearchHaystack({
    code: "insufficient_funds",
    displayName: "Insufficient Funds",
    category: "Soft decline",
  });

  it("matches the underscore code, the hyphen form, and a phrase", () => {
    expect(declineQueryMatches(haystack, "insufficient_funds")).toBe(true);
    expect(declineQueryMatches(haystack, "insufficient-funds")).toBe(true);
    expect(declineQueryMatches(haystack, "insufficient funds")).toBe(true);
    expect(declineQueryMatches(haystack, "expired card")).toBe(false);
    expect(declineQueryMatches(haystack, "")).toBe(true);
  });

  it("treats an exact code in either form as that code", () => {
    const codes = ["insufficient_funds", "expired_card"];
    expect(exactDeclineCode("insufficient-funds", codes)).toBe("insufficient_funds");
    expect(exactDeclineCode("expired_card", codes)).toBe("expired_card");
    expect(exactDeclineCode("card", codes)).toBeNull();
    expect(declineCodePath("insufficient_funds")).toBe("/decline-codes/insufficient-funds");
  });
});
