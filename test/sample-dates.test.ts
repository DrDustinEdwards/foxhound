import { afterEach, describe, expect, it, vi } from "vitest";

import { exampleMail } from "~/lib/marketing/email-sample";
import { sampleDay, sampleDaySpoken, sampleMonthDay } from "~/lib/marketing/sample-dates";

afterEach(() => vi.useRealTimers());

describe("sample dates", () => {
  it("count from today, across a year's end", () => {
    vi.useFakeTimers({ now: Date.UTC(2027, 0, 1, 1) });
    expect(sampleDay(-1)).toBe("Dec 31, 2026");
    expect(sampleDay(1)).toBe("Jan 2, 2027");
    expect(sampleDaySpoken(-1)).toBe("December 31");
    expect(sampleMonthDay(1, 15)).toBe("Dec 15, 2026");
    expect(exampleMail("soft").parts.join(" ")).toContain("on December 31.");
  });
});
