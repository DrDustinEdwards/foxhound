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
    // One card a month is the case that drew a 0.5 tick.
    const svg = drawExpiringCardsTimeline(
      [
        { label: "Jan 2027", count: 1 },
        { label: "Feb 2027", count: 1 },
      ],
      400,
    );
    const ticks = [...svg.matchAll(/>(\d+(?:\.\d+)?)</g)].map((m) => m[1]);
    expect(ticks).toContain("1");
    expect(ticks.filter((t) => t.includes("."))).toEqual([]);
  });
});
