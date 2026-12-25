import { describe, expect, it } from "vitest";
import { calculatorFigures } from "../app/lib/marketing/calculator-math";

const figures = (mrr: number, failureShare: number, recoveryShare: number) =>
  calculatorFigures({
    mrr,
    failureShare,
    recoveryShare,
    stripeRecoveryRatePercent: 55,
    recoveryFeeBps: 2000,
  });

describe("calculatorFigures", () => {
  it("gives the page's starting figures", () => {
    expect(figures(25_000, 8, 52)).toEqual({
      failedRevenue: 2000,
      stripeRecovers: 1100,
      remaining: 900,
      foxhoundRecovers: 468,
      stillUnpaid: 432,
      foxhoundFee: 94,
      netGain: 374,
      netGainAnnual: 4488,
    });
  });

  it("splits the failed payments into three parts that add up", () => {
    for (const [mrr, failure, recovery] of [
      [1000, 0, 0],
      [37_000, 7, 33],
      [500_000, 20, 100],
    ] as const) {
      const f = figures(mrr, failure, recovery);
      expect(f.stripeRecovers + f.foxhoundRecovers + f.stillUnpaid).toBe(f.failedRevenue);
      expect(f.stillUnpaid).toBeGreaterThanOrEqual(0);
    }
  });
});
