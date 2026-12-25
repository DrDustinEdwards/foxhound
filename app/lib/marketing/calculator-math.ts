import { formatCount } from "@drdustinedwards/site-helpers/text";

// The home page's recovery calculator's math, shared with the calculator island (islands/calculator.ts) that runs it on a page that
// does not hydrate. The island is bundled on its own, so the one import is Prelum's dependency-free ./text and the constants come in
// as arguments.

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
  const failedRevenue = Math.round((mrr * failureShare) / 100); // the visitor's assumed share of MRR that fails
  const stripeRecovers = Math.round(failedRevenue * (stripeRecoveryRatePercent / 100));
  const remaining = failedRevenue - stripeRecovers; // what Stripe could not get
  const foxhoundRecovers = Math.round(remaining * (recoveryShare / 100));
  const foxhoundFee = Math.round((foxhoundRecovers * recoveryFeeBps) / 10_000); // the outcome fee
  const netGain = foxhoundRecovers - foxhoundFee; // net to merchant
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

/** Whether any finger still down is on a slider: while one is, the calculator keeps its answer in view (home-motion.css). */
export const onSlider = (touches: TouchList): boolean =>
  Array.from(touches).some((touch) => touch.target instanceof HTMLInputElement);
