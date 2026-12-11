import { describe, expect, it } from "vitest";

import { AUDIT_BLOCKS, AUDIT_PRICING, AUDIT_SCOPES, AUDIT_STEPS } from "~/lib/marketing/audit-copy";
import { AUDIT_GUIDE } from "~/lib/marketing/docs-audit";
import { PRICING_CARDS } from "~/lib/marketing/pricing-copy";

// The audit's copy names every scope it reads, and any count of scopes it states is the count it lists.

describe("the audit's scopes in the copy", () => {
  it("every stated count of scopes is the number of scopes the copy lists", () => {
    const titles = AUDIT_SCOPES.map((s) => s.title);
    expect(titles).toEqual([
      "Failed invoices",
      "Failed one-time payments",
      "Expiring cards",
      "Open disputes",
      "Business health",
    ]);
    expect(AUDIT_BLOCKS.scopes.title).toBe("Five scopes. One diagnostic.");
    expect(AUDIT_STEPS[1].body).toMatch(/^Five scopes read your account/);
    expect(AUDIT_PRICING.points[0]).toMatch(/^Five diagnostic scopes: /);
    for (const title of titles) {
      const words = title.replace(/^Open /, "").toLowerCase();
      expect(AUDIT_STEPS[1].body).toContain(words);
      expect(AUDIT_PRICING.points[0]).toContain(words);
    }
    // The guide says the same number and has one heading per scope, in the same order.
    const [intro, scopes] = AUDIT_GUIDE.sections;
    expect(JSON.stringify(intro.body)).toContain("It reads five scopes");
    expect(scopes.heading).toBe("The five scopes");
    const headings = scopes.body.flatMap((block) =>
      typeof block === "object" && block.kind === "h3" ? [block.text] : [],
    );
    expect(headings).toEqual(titles);
  });

  it("the pricing card lists failed one-time payments beside failed invoices", () => {
    const card = PRICING_CARDS.find((c) => c.id === "audit")!;
    expect(card.description).toContain("Failed invoices, failed one-time payments, expiring cards");
    expect(card.features.slice(0, 2)).toEqual([
      "Failed invoice analysis",
      "Failed one-time payment analysis",
    ]);
  });
});
