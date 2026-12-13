import { describe, expect, it } from "vitest";

import { breachesThreshold } from "~/lib/intelligence/alerts";

describe("breachesThreshold", () => {
  it.each([
    ["above", 51, 50, true],
    ["above", 50, 50, false],
    ["above", 49, 50, false],
    ["below", 39, 40, true],
    ["below", 40, 40, false],
    ["below", 41, 40, false],
  ] as const)("%s: %i against %i is %s", (direction, actual, threshold, breached) => {
    expect(breachesThreshold(direction, actual, threshold)).toBe(breached);
  });
});
