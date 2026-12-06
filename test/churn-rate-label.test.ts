import { describe, expect, it } from "vitest";

import { churnRateLabel } from "~/lib/dashboard/churn-rate";

describe("churnRateLabel", () => {
  it("formats basis points as a percent with one decimal", () => {
    expect(churnRateLabel(125)).toBe("1.3%");
    expect(churnRateLabel(0)).toBe("0.0%");
  });

  it("says not measured for an unknown rate instead of showing 0.0%", () => {
    expect(churnRateLabel(null)).toBe("not measured yet");
  });
});
