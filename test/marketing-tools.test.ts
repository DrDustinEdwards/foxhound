import { describe, expect, it } from "vitest";

import { DECLINE_CATEGORIES } from "~/lib/constants";
import { CATEGORY_LABEL, DECLINE_CODES, declineCodePath } from "~/lib/decline-codes/codes";
import { humanizeDisputeReason } from "~/lib/disputes/labels";
import { TOOL_PAGES, toolForPost, toolSitemapPaths } from "~/lib/marketing/tools/catalog";
import { checkDescriptor, suffixRoom } from "~/lib/marketing/tools/descriptor";
import {
  declineJumpHref,
  declineQueryMatches,
  declineSearchBlob,
  matchingDeclineItems,
} from "~/lib/marketing/tools/decline-search";
import { CARD_UPDATE_LINK, dunningSequence } from "~/lib/marketing/tools/dunning";
import { buildRebuttal, REBUTTAL_REASONS } from "~/lib/marketing/tools/rebuttal";

// Em dash and en dash, written as escapes so the source itself stays free of them.
const DASH = /[\u2014\u2013]/;

function rule(report: ReturnType<typeof checkDescriptor>, id: string) {
  const found = report.rules.find((item) => item.id === id);
  if (!found) throw new Error(`missing rule ${id}`);
  return found;
}

const declineItems = DECLINE_CODES.map((code) => ({
  code: code.code,
  displayName: code.displayName,
  categoryLabel: CATEGORY_LABEL.soft,
  href: declineCodePath(code.code),
}));

describe("statement descriptor checker", () => {
  it("leaves every rule unchecked until there is text", () => {
    const report = checkDescriptor({ descriptor: "", prefix: "", suffix: "" });
    expect(report.rules.every((item) => item.status === "pending")).toBe(true);
    expect(report.preview).toBe("YOUR BRAND");
    expect(report.summary).toMatch(/type a descriptor/i);
  });

  it("accepts a recognizable static descriptor", () => {
    const report = checkDescriptor({ descriptor: "ACME SOFTWARE", prefix: "", suffix: "" });
    expect(rule(report, "descriptor-length").status).toBe("pass");
    expect(rule(report, "descriptor-latin").status).toBe("pass");
    expect(rule(report, "descriptor-letter").status).toBe("pass");
    expect(rule(report, "descriptor-banned").status).toBe("pass");
    expect(rule(report, "descriptor-common").status).toBe("pass");
    expect(report.preview).toBe("ACME SOFTWARE");
  });

  it("fails a descriptor that is too short, only digits, or only a generic word", () => {
    expect(
      rule(checkDescriptor({ descriptor: "ACME", prefix: "", suffix: "" }), "descriptor-length")
        .status,
    ).toBe("fail");
    expect(
      rule(checkDescriptor({ descriptor: "12345", prefix: "", suffix: "" }), "descriptor-letter")
        .status,
    ).toBe("fail");
    expect(
      rule(checkDescriptor({ descriptor: "PAYMENT", prefix: "", suffix: "" }), "descriptor-common")
        .status,
    ).toBe("fail");
    expect(
      rule(
        checkDescriptor({ descriptor: "ONLINE PAYMENT", prefix: "", suffix: "" }),
        "descriptor-common",
      ).status,
    ).toBe("fail");
  });

  it("rejects the characters Stripe disallows and non-Latin letters", () => {
    const banned = checkDescriptor({ descriptor: "ACME* STORE", prefix: "", suffix: "" });
    expect(rule(banned, "descriptor-banned").status).toBe("fail");
    const foreign = checkDescriptor({
      descriptor: "TOKYO SHOP \u6771\u4eac",
      prefix: "",
      suffix: "",
    });
    expect(rule(foreign, "descriptor-latin").status).toBe("fail");
  });

  it("builds Stripe's prefix, asterisk, space, and suffix example", () => {
    const report = checkDescriptor({ descriptor: "", prefix: "RUNCLUB", suffix: "OCT MARATHON" });
    expect(report.preview).toBe("RUNCLUB* OCT MARATHON");
    expect(rule(report, "prefix-length").status).toBe("pass");
    expect(rule(report, "prefix-room").status).toBe("pass");
    expect(rule(report, "complete-length").status).toBe("pass");
    expect(suffixRoom("RUNCLUB".length)).toBe(13);
  });

  it("fails a suffix that Stripe would cut, and one the API would reject", () => {
    const cut = checkDescriptor({ descriptor: "", prefix: "RUNCLUB", suffix: "INV-1234567890" });
    expect(rule(cut, "suffix-length").status).toBe("pass");
    expect(rule(cut, "complete-length").status).toBe("fail");
    const rejected = checkDescriptor({
      descriptor: "",
      prefix: "RUNCLUB",
      suffix: "X".repeat(23),
    });
    expect(rule(rejected, "suffix-length").status).toBe("fail");
  });

  it("requires a prefix before a suffix, and a letter in both", () => {
    const missing = checkDescriptor({ descriptor: "", prefix: "", suffix: "OCT PLAN" });
    expect(rule(missing, "prefix-length").status).toBe("fail");
    const digits = checkDescriptor({ descriptor: "", prefix: "123456", suffix: "7890" });
    expect(rule(digits, "prefix-letter").status).toBe("fail");
    expect(rule(digits, "suffix-letter").status).toBe("fail");
  });

  it("warns when a long static descriptor would be cut to a 10 character prefix", () => {
    const report = checkDescriptor({ descriptor: "ACME SOFTWARE INC", prefix: "", suffix: "" });
    expect(report.tips.some((tip) => tip.includes("10 characters"))).toBe(true);
    expect(DASH.test(report.tips.join(" "))).toBe(false);
  });
});

describe("rebuttal letter templates", () => {
  it("uses Foxhound's dispute reason labels and a letter for each one", () => {
    expect(REBUTTAL_REASONS.map((reason) => reason.id)).toEqual([
      "fraudulent",
      "unrecognized",
      "subscription_canceled",
      "product_not_received",
      "duplicate",
      "credit_not_processed",
      "product_unacceptable",
      "customer_initiated",
      "debit_not_authorized",
      "general",
      "bank_cannot_process",
      "incorrect_account_details",
      "insufficient_funds",
      "check_returned",
    ]);
    for (const reason of REBUTTAL_REASONS) {
      expect(reason.label).toBe(humanizeDisputeReason(reason.id));
      const letter = buildRebuttal({
        reason: reason.id,
        business: "Acme",
        customer: "Jordan Lee",
        amount: "$49.00",
        chargeDate: "March 3, 2026",
        product: "Pro plan",
        facts: "Order 1001 shipped.",
      });
      expect(letter.letter).toContain("Acme");
      expect(letter.letter).toContain("Order 1001 shipped.");
      expect(letter.evidence.some((field) => field.field === "uncategorized_text")).toBe(true);
      expect(new Set(letter.evidence.map((field) => field.field)).size).toBe(
        letter.evidence.length,
      );
      expect(DASH.test(letter.letter)).toBe(false);
    }
  });

  it("keeps blanks in the template until the fields are filled", () => {
    const letter = buildRebuttal({
      reason: "fraudulent",
      business: "",
      customer: "",
      amount: "",
      chargeDate: "",
      product: "",
      facts: "",
    });
    expect(letter.letter).toContain("[Your business]");
    expect(letter.letter).toContain("[Customer name]");
    expect(letter.letter).toContain("Do not invent");
  });

  it("changes the evidence list with the reason", () => {
    const fraud = buildRebuttal({
      reason: "fraudulent",
      business: "Acme",
      customer: "",
      amount: "",
      chargeDate: "",
      product: "",
      facts: "",
    });
    const duplicate = buildRebuttal({
      reason: "duplicate",
      business: "Acme",
      customer: "",
      amount: "",
      chargeDate: "",
      product: "",
      facts: "",
    });
    expect(fraud.evidence.map((field) => field.field)).toContain("customer_purchase_ip");
    expect(duplicate.evidence.map((field) => field.field)).toContain("duplicate_charge_id");
    expect(fraud.letter).not.toBe(duplicate.letter);
  });
});

describe("dunning email sequences", () => {
  it("writes one note for a revoked authorization and three for every other category", () => {
    for (const category of DECLINE_CATEGORIES) {
      const sequence = dunningSequence({ company: "Acme", tone: "friendly", category });
      expect(sequence.emails).toHaveLength(category === "revoked" ? 1 : 3);
      for (const email of sequence.emails) {
        expect(email.text).toContain("Acme");
        expect(email.text).toContain(CARD_UPDATE_LINK);
        expect(DASH.test(email.text)).toBe(false);
      }
    }
  });

  it("does not promise a retry where the category forbids one", () => {
    const text = (category: string) =>
      dunningSequence({ company: "Acme", tone: "direct", category })
        .emails.map((email) => email.text)
        .join("\n");
    expect(text("soft")).toMatch(/try the card again|try again/i);
    expect(text("network")).toMatch(/try again/i);
    expect(text("expired").toLowerCase()).toContain("will not");
    expect(text("fraud").toLowerCase()).toContain("will not");
    expect(text("revoked").toLowerCase()).toContain("will not charge this card again");
    expect(text("unknown").toLowerCase()).toContain("will not guess");
  });

  it("changes the wording with the tone", () => {
    const friendly = dunningSequence({ company: "Acme", tone: "friendly", category: "soft" });
    const formal = dunningSequence({ company: "Acme", tone: "formal", category: "soft" });
    expect(friendly.emails[0]?.subject).not.toBe(formal.emails[0]?.subject);
    expect(formal.emails[0]?.text).toContain("Sincerely,");
    expect(friendly.emails[0]?.text).toContain("Thank you,");
  });
});

describe("decline code search", () => {
  it("matches underscore, hyphen, and spaced forms of a code", () => {
    const funds = declineItems.find((item) => item.code === "insufficient_funds");
    expect(funds).toBeDefined();
    const blob = declineSearchBlob(funds!.code, funds!.displayName, "Soft decline");
    expect(declineQueryMatches(blob, "insufficient_funds")).toBe(true);
    expect(declineQueryMatches(blob, "insufficient-funds")).toBe(true);
    expect(declineQueryMatches(blob, "insufficient funds")).toBe(true);
    expect(declineQueryMatches(blob, "insufficientfunds")).toBe(true);
    expect(declineQueryMatches(blob, "not-a-real-code")).toBe(false);
    expect(matchingDeclineItems(declineItems, "").length).toBe(DECLINE_CODES.length);
  });

  it("jumps to the hyphenated page for an exact code", () => {
    const broad = matchingDeclineItems(declineItems, "card");
    expect(broad.length).toBeGreaterThan(1);
    expect(declineJumpHref(broad, "card")).toBeNull();
    expect(
      declineJumpHref(matchingDeclineItems(declineItems, "do-not-honor"), "do-not-honor"),
    ).toBe(declineCodePath("do_not_honor"));
    expect(
      declineJumpHref(
        matchingDeclineItems(declineItems, "insufficient-funds"),
        "insufficient-funds",
      ),
    ).toBe(declineCodePath("insufficient_funds"));
  });
});

describe("tool catalog", () => {
  it("points the three published posts back at their tools", () => {
    expect(toolForPost("stripe-billing-descriptor")?.path).toBe("/tools/statement-descriptor");
    expect(toolForPost("chargeback-rebuttal-letter")?.path).toBe("/tools/rebuttal-letter");
    expect(toolForPost("dunning-email-sequence")?.path).toBe("/tools/dunning-emails");
    expect(toolSitemapPaths()).toEqual([
      "/tools",
      "/tools/statement-descriptor",
      "/tools/rebuttal-letter",
      "/tools/dunning-emails",
    ]);
    expect(new Set(TOOL_PAGES.map((tool) => tool.path)).size).toBe(TOOL_PAGES.length);
  });
});
