import { formatMoneyShort } from "@dustinedwards/site-runtime/money";
import { DISPUTE_FEE_BPS, DISPUTE_FEE_CAP_CENTS, RECOVERY_FEE_BPS } from "~/lib/constants";

// Client-safe types and formatting for /billing; page.server.ts builds the rows.

const BPS_PER_PERCENT = 100;

export const RECOVERY_FEE_PERCENT = RECOVERY_FEE_BPS / BPS_PER_PERCENT;
export const DISPUTE_FEE_PERCENT = DISPUTE_FEE_BPS / BPS_PER_PERCENT;
/** "$500": the per-dispute fee cap as every page says it. */
export const DISPUTE_FEE_CAP_LABEL = formatMoneyShort(DISPUTE_FEE_CAP_CENTS, "usd");

export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export type FeeStatusTone = "ok" | "crit" | "neutral";

export interface RecoveryHistoryRow {
  invoiceId: string;
  periodLabel: string;
  currency: string;
  recoveredCents: number;
  feeCents: number;
  /** Credit notes against these fees, positive. */
  creditedCents: number;
  statusLabel: string;
  statusTone: FeeStatusTone;
  invoiceUrl: string | null;
  stripeInvoiceId: string | null;
}

export interface DisputeFeeRow {
  key: string;
  disputeId: string;
  currency: string;
  disputeAmountCents: number;
  feeCents: number;
  /** True when the $500 cap held the fee below the percentage. */
  feeCapped: boolean;
  /** Credit notes against this fee, positive. */
  creditedCents: number;
  statusLabel: string;
  statusTone: FeeStatusTone;
  invoiceUrl: string | null;
  stripeInvoiceId: string | null;
}
