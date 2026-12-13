import { describe, expect, it } from "vitest";

import { computeHealthScore, type HealthScoreInput } from "~/lib/intelligence/risk";

const NOW_MS = new Date("2026-07-20T00:00:00.000Z").getTime();
const DAY_MS = 24 * 60 * 60 * 1000;

const BASELINE_INPUT: HealthScoreInput = {
  nowMs: NOW_MS,
  subscriptionAgeDays: 0,
  planChangeCount: 0,
  seatChangeCount: 0,
  intervalSwitchCount: 0,
  paymentLatencyDriftDays: null,
  refundCount: 0,
  disputeCount: 0,
  recoverySignals: { failedPaymentCount: 0, recoveredCount: 0, avgDaysToRecover: null },
  engagementSignals: { openCount: 0, clickCount: 0, lastEngagedAtMs: null },
};

describe("computeHealthScore (universal coverage, never unknown)", () => {
  it("scores an honest middle score with no factors for an all-baseline customer", () => {
    const result = computeHealthScore(BASELINE_INPUT);
    expect(result.score).toBe(70);
    expect(result.factors).toEqual([]);
  });

  it.each([
    [
      "improving (earlier) payment latency drift",
      { paymentLatencyDriftDays: -20 },
      "payment_latency",
      10,
    ],
    ["tenure", { subscriptionAgeDays: 900 }, "tenure", 15],
  ] as const)("rewards %s, capped", (_name, over, signal, capped) => {
    const result = computeHealthScore({ ...BASELINE_INPUT, ...over });
    expect(result.score).toBeGreaterThan(70);
    expect(result.factors.find((f) => f.signal === signal)?.deltaPoints).toBe(capped);
  });

  // Recovery engagement: none at all after recovery mail, gone stale, or recent.
  it.each([
    [
      "penalizes zero engagement when recovery communications were sent",
      { failedPaymentCount: 2, recoveredCount: 0, avgDaysToRecover: null },
      { openCount: 0, clickCount: 0, lastEngagedAtMs: null },
      -10,
    ],
    [
      "penalizes stale engagement less than zero engagement",
      { failedPaymentCount: 1, recoveredCount: 1, avgDaysToRecover: 2 },
      { openCount: 1, clickCount: 1, lastEngagedAtMs: NOW_MS - 200 * DAY_MS },
      -5,
    ],
    [
      "does not penalize recent engagement",
      { failedPaymentCount: 1, recoveredCount: 1, avgDaysToRecover: 1 },
      { openCount: 1, clickCount: 1, lastEngagedAtMs: NOW_MS - 10 * DAY_MS },
      undefined,
    ],
  ])("%s", (_name, recoverySignals, engagementSignals, delta) => {
    const result = computeHealthScore({ ...BASELINE_INPUT, recoverySignals, engagementSignals });
    expect(result.factors.find((f) => f.signal === "recovery_engagement")?.deltaPoints).toBe(delta);
  });

  it("clamps the final score to [0, 100]", () => {
    const worst = computeHealthScore({
      ...BASELINE_INPUT,
      paymentLatencyDriftDays: 60,
      planChangeCount: 10,
      intervalSwitchCount: 10,
      refundCount: 10,
      disputeCount: 10,
      recoverySignals: { failedPaymentCount: 5, recoveredCount: 0, avgDaysToRecover: null },
    });
    expect(worst.score).toBe(0);

    const best = computeHealthScore({
      ...BASELINE_INPUT,
      paymentLatencyDriftDays: -60,
      subscriptionAgeDays: 5000,
    });
    expect(best.score).toBeLessThanOrEqual(100);
  });
});
