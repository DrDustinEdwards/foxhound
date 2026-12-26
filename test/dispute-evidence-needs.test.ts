import { expect, it } from "vitest";

import { EVIDENCE_REASONS, evidenceNeeds } from "~/lib/disputes/evidence-needs";

it("lists each kind once for every reason, since Stripe takes one file of each", () => {
  for (const reason of EVIDENCE_REASONS) {
    const kinds = evidenceNeeds(reason).map((n) => n.kind);
    expect(new Set(kinds).size, reason).toBe(kinds.length);
  }
});

it("asks for the general files when Stripe sends a reason it does not know", () => {
  expect(evidenceNeeds("a_new_reason")).toEqual(evidenceNeeds("general"));
});
