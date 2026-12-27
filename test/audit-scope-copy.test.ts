import { describe, expect, it } from "vitest";

import { AUDIT_SCOPES, AUDIT_STEPS } from "~/lib/marketing/audit-copy";
import { AUDIT_GUIDE } from "~/lib/marketing/docs-audit";

// The audit's copy names every scope it reads, and any count of scopes it states is the count it lists.

describe("the audit's scopes in the copy", () => {
  it("every stated count of scopes is the number of scopes the copy lists", () => {
    const titles = AUDIT_SCOPES.map((s) => s.title);
    expect(titles).toEqual([
      "Failed Invoices",
      "Failed One-Time Payments",
      "Expiring Cards",
      "Open Disputes",
      "Business Health",
    ]);
    expect(AUDIT_STEPS[1].body).toMatch(/^Foxhound reads five parts of your account\./);
    // The guide says the same number and has one heading per scope, in the same order.
    const [intro, scopes] = AUDIT_GUIDE.sections;
    expect(JSON.stringify(intro.body)).toContain("It reads five scopes");
    expect(scopes.heading).toBe("The Five Scopes");
    const headings = scopes.body.flatMap((block) =>
      typeof block === "object" && block.kind === "h3" ? [block.text] : [],
    );
    expect(headings).toEqual(titles);
  });
});
