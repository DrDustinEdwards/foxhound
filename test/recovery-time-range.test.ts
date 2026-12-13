import { describe, expect, it } from "vitest";

import { resolvePaymentTimeRangeCutoff } from "~/lib/recovery/time-range";

const NOW = new Date("2026-07-24T15:30:00.000Z").getTime();
const DAY_MS = 24 * 60 * 60 * 1000;

describe("resolvePaymentTimeRangeCutoff", () => {
  it.each([
    ["all", null],
    ["today", Date.UTC(2026, 6, 24)],
    ["7d", NOW - 7 * DAY_MS],
    ["30d", NOW - 30 * DAY_MS],
    ["90d", NOW - 90 * DAY_MS],
  ] as const)(
    "'%s' cuts off at %s ('today' is the UTC day start, Nd is N days back)",
    (range, expected) => {
      expect(resolvePaymentTimeRangeCutoff(range, NOW)).toBe(expected);
    },
  );
});
