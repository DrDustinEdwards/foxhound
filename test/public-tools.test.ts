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
import {
  EMPTY_LETTER_INPUT,
  fieldsClearedOnReasonChange,
  rebuttalLetter,
  REBUTTAL_REASONS,
} from "~/lib/tools/rebuttal-letter";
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
  "cancellation_policy",
  "refund_policy",
  "shipping_documentation",
  "duplicate_charge_documentation",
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
    expect(check("descriptor-latin", { descriptor: "ACME é" })?.pass).toBe(true);
    expect(check("descriptor-latin", { descriptor: "ACME?" })?.pass).toBe(true);
    expect(check("descriptor-latin", { descriptor: "ACME_1" })?.pass).toBe(true);
    expect(check("descriptor-latin", { descriptor: "ACME 漢" })?.pass).toBe(false);
  });

  it("fails a single common term and keeps trailing spaces in the count", () => {
    const payment = checkStatementDescriptor({ descriptor: "PAYMENT", prefix: "", suffix: "" });
    expect(payment.ok).toBe(false);
    expect(check("common-term", { descriptor: "PAYMENT" })?.pass).toBe(false);
    expect(payment.preview).toBe("PAYMENT");
    const spaced = checkStatementDescriptor({ descriptor: "ACME ", prefix: "", suffix: "" });
    expect(check("descriptor-length", { descriptor: "ACME " })?.pass).toBe(true);
    expect(spaced.checks.find((item) => item.id === "edge-spaces")?.kind).toBe("warning");
    expect(spaced.preview.startsWith("ACME")).toBe(true);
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
    const marathon = check("complete-length", {
      descriptor: "ACME INC",
      prefix: "RUNCLUB",
      suffix: "OCT MARATHON",
    });
    expect(marathon?.kind).toBe("warning");
    expect(fitted.ok).toBe(true);
    expect(
      check("complete-length", {
        descriptor: "ACME INC",
        prefix: "RUNCLUB",
        suffix: "PLAN123456",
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
    const long = checkStatementDescriptor({ descriptor: "A".repeat(80), prefix: "", suffix: "" });
    expect(long.preview).toHaveLength(22);
    const shortPrefix = checkStatementDescriptor({
      descriptor: "ACME INC",
      prefix: "AB",
      suffix: "",
    });
    expect(shortPrefix.checks.find((item) => item.id === "short-prefix")?.kind).toBe("warning");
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
    expect(result.letter).not.toContain("State whether");
    expect(result.letter).not.toContain("Say so");
    expect(result.letter).not.toContain(EM_DASH);
    expect(result.evidence.map((item) => item.field)).toContain("cancellation_policy");
    expect(result.evidence.find((item) => item.field === "cancellation_policy")?.kind).toBe("file");
    expect(result.evidence.find((item) => item.field === "customer_communication")?.kind).toBe(
      "file",
    );
    expect(result.evidence.every((item) => STRIPE_EVIDENCE_FIELDS.includes(item.field))).toBe(true);
  });

  it("clears the free-text field when the reason changes, even if the new reason still shows it", () => {
    const cleared = fieldsClearedOnReasonChange("subscription_canceled", "fraudulent");
    expect(cleared).toContain("detail");
    expect(cleared).toContain("cancelReceived");
    expect(cleared).not.toContain("accessDate");
    expect(fieldsClearedOnReasonChange("fraudulent", "fraudulent")).toEqual([]);
  });

  it("covers every listed reason with a letter and uncategorized_text", () => {
    for (const reason of REBUTTAL_REASONS) {
      const result = rebuttalLetter({ ...EMPTY_LETTER_INPUT, reason });
      expect(result.letter.length).toBeGreaterThan(80);
      expect(result.evidence.some((item) => item.field === "uncategorized_text")).toBe(true);
      expect(result.letter).not.toContain("State whether");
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
    expect(sequence.emails[0]?.body.toLowerCase()).not.toContain("withdrawn");
    expect(sequence.note.toLowerCase()).toContain("does not");
    const fraud = dunningSequence({ company: "Acme", tone: "plain", category: "fraud" });
    const fraudText = fraud.emails.map((email) => `${email.subject}\n${email.body}`).join("\n");
    expect(fraudText.toLowerCase()).not.toMatch(/fraud|flagged|stolen|lost card/);
    const soft = dunningSequence({ company: "Acme", tone: "plain", category: "soft" });
    expect(soft.emails[0]?.body.toLowerCase()).not.toContain("temporary");
    expect(soft.emails[0]?.when).toBe("Day 1 (5 hours)");
    const expired = dunningSequence({ company: "Acme", tone: "plain", category: "expired" });
    expect(expired.note.toLowerCase()).toContain("changed");
    expect(expired.note.toLowerCase()).not.toContain("silent retry");
  });

  it("changes the subject with the tone", () => {
    const plain = dunningSequence({ company: "Acme", tone: "plain", category: "soft" });
    const direct = dunningSequence({ company: "Acme", tone: "direct", category: "soft" });
    expect(plain.emails.at(-1)?.subject).not.toBe(direct.emails.at(-1)?.subject);
  });

  it("gives each follow-up its own opening and marks the last email", () => {
    const { emails } = dunningSequence({ company: "Acme", tone: "plain", category: "soft" });
    const openings = emails.slice(1).map((email) => email.body.split("\n\n")[1]);
    expect(new Set(openings).size).toBe(openings.length);
    expect(emails.at(-1)?.body).toContain("This is the last note about this payment.");
    expect(emails.at(-1)?.subject).toContain("Last note");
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
    expect(declineQueryMatches(haystack, "e")).toBe(true);
    expect(declineQueryMatches(haystack, "card")).toBe(false);
  });

  it("treats an exact code in either form as that code", () => {
    const codes = ["insufficient_funds", "expired_card"];
    expect(exactDeclineCode("insufficient-funds", codes)).toBe("insufficient_funds");
    expect(exactDeclineCode("expired_card", codes)).toBe("expired_card");
    expect(exactDeclineCode("card", codes)).toBeNull();
    expect(declineCodePath("insufficient_funds")).toBe("/decline-codes/insufficient-funds");
  });
});
