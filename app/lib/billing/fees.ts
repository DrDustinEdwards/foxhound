import { DISPUTE_FEE_BPS, RECOVERY_FEE_BPS } from "~/lib/constants";
import { currencyExponent } from "@dustinedwards/site-runtime/money";

// The ONE place fee amounts are computed; never re-derive the math inline. Minor units in and out.

const BPS_DIVISOR = 10_000;

/** What a recovery's fee is taken on. */
export function unrefundedCents(amountCents: number, refundedCents: number): number {
  return Math.max(0, amountCents - refundedCents);
}

export function recoveryFeeCents(recoveredAmountCents: number): number {
  return Math.round((recoveredAmountCents * RECOVERY_FEE_BPS) / BPS_DIVISOR);
}

/** `capMinorUnits` is the FX-converted cap frozen on the dispute row (dispute-cap.ts). */
export function disputeFeeCents(disputedAmountCents: number, capMinorUnits: number): number {
  const raw = Math.round((disputedAmountCents * DISPUTE_FEE_BPS) / BPS_DIVISOR);
  return Math.min(raw, capMinorUnits);
}

/**
 * Stripe requires three-decimal currencies (KWD, BHD, JOD, OMR, TND) in multiples of 10, so round before the fee is
 * written to the ledger.
 */
export function feeForCurrency(feeMinorUnits: number, currency: string): number {
  return currencyExponent(currency) === 3 ? Math.round(feeMinorUnits / 10) * 10 : feeMinorUnits;
}
