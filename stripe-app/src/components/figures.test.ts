import { describe, expect, it } from "vitest";

import { formatDate } from "./figures";

// Stripe's review requirements: a 3-letter month with no period, and a comma between the day and the year.
describe("formatDate", () => {
  it("writes a date as Jan 3, 2021", () => {
    expect(formatDate("2021-01-03T12:00:00.000Z")).toBe("Jan 3, 2021");
    expect(formatDate("2026-09-09T12:00:00.000Z")).toBe("Sep 9, 2026");
  });
});
