import { describe, expect, it } from "vitest";

import { drawExpiringCardsTimeline } from "~/lib/audit/timeline";

describe("expiring cards chart", () => {
  it("marks a peak month only when one month has more cards", () => {
    const tied = drawExpiringCardsTimeline(
      [
        { label: "Jan 2027", count: 1 },
        { label: "Feb 2027", count: 1 },
      ],
      400,
    );
    expect(tied).not.toContain("Most cards expiring");
    const peaked = drawExpiringCardsTimeline(
      [
        { label: "Jan 2027", count: 3 },
        { label: "Feb 2027", count: 1 },
      ],
      400,
    );
    expect(peaked).toContain("Most cards expiring");
  });

  it("counts in whole cards", () => {
    const svg = drawExpiringCardsTimeline([{ label: "Jan 2027", count: 1 }], 400);
    expect(svg).not.toContain(">0.5<");
  });
});
