import { formatCount } from "@drdustinedwards/site-helpers/text";

// Shared with the calculator island (islands/calculator.ts), which is bundled on its own for a page that does not
// hydrate: the one import is dependency-free and the constants come in as arguments.

export interface CalculatorInputs {
  mrr: number;
  failureShare: number;
  recoveryShare: number;
  stripeRecoveryRatePercent: number;
  recoveryFeeBps: number;
}

export function calculatorFigures({
  mrr,
  failureShare,
  recoveryShare,
  stripeRecoveryRatePercent,
  recoveryFeeBps,
}: CalculatorInputs) {
  const failedRevenue = Math.round((mrr * failureShare) / 100); // the visitor's assumed failing share
  const stripeRecovers = Math.round(failedRevenue * (stripeRecoveryRatePercent / 100));
  const remaining = failedRevenue - stripeRecovers;
  const foxhoundRecovers = Math.round(remaining * (recoveryShare / 100));
  const foxhoundFee = Math.round((foxhoundRecovers * recoveryFeeBps) / 10_000);
  const netGain = foxhoundRecovers - foxhoundFee;
  return {
    failedRevenue,
    stripeRecovers,
    remaining,
    foxhoundRecovers,
    stillUnpaid: remaining - foxhoundRecovers,
    foxhoundFee,
    netGain,
    netGainAnnual: netGain * 12,
  };
}

export function fmt(n: number): string {
  return "$" + formatCount(n);
}

/** While a finger is on a slider the calculator keeps its answer in view (home-motion.css). */
export const onSlider = (touches: TouchList): boolean =>
  Array.from(touches).some((touch) => touch.target instanceof HTMLInputElement);
