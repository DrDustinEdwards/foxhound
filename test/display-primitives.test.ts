import { describe, expect, it } from "vitest";

import { churnRateLabel } from "~/lib/dashboard/churn-rate";
import { recoveryRateBand } from "~/lib/dashboard/recovery-rate";

describe("recoveryRateBand", () => {
  it("names the band at and around each boundary", () => {
    expect(recoveryRateBand(0)).toBe("Below target");
    expect(recoveryRateBand(20)).toBe("Below target");
    expect(recoveryRateBand(21)).toBe("Near target");
    expect(recoveryRateBand(35)).toBe("Near target");
    expect(recoveryRateBand(36)).toBe("Above target");
    expect(recoveryRateBand(100)).toBe("Above target");
  });

  it("distinguishes no-history from a genuine zero", () => {
    expect(recoveryRateBand(null)).toBe("No failures yet");
  });
});

describe("churnRateLabel", () => {
  it("formats basis points as a percent, and says not measured for an unknown rate instead of 0.0%", () => {
    expect(churnRateLabel(125)).toBe("1.3%");
    expect(churnRateLabel(0)).toBe("0.0%");
    expect(churnRateLabel(null)).toBe("not measured yet");
  });
});
