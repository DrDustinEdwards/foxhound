import { currencyExponent, formatMoneyShort } from "@dustinedwards/site-runtime/money";

import type { FailedPaymentSort } from "~/lib/recovery/queries.server";
import { isPaymentTimeRange, type PaymentTimeRange } from "~/lib/recovery/time-range";

// /recovery/payments: client-safe pieces. Nothing here may import a .server module.

export const PAYMENTS_PAGE_SIZE_OPTIONS = [10, 25, 50, 100, "all"] as const;
export type PaymentsPageSize = (typeof PAYMENTS_PAGE_SIZE_OPTIONS)[number];
export const PAYMENTS_DEFAULT_PAGE_SIZE: PaymentsPageSize = 25;

/** Shared by the list and its CSV export. */
export function parsePaymentsPageSize(value: string | null): PaymentsPageSize {
  if (value === "all") return "all";
  const n = Number(value);
  return (PAYMENTS_PAGE_SIZE_OPTIONS as readonly (number | "all")[]).includes(n)
    ? (n as PaymentsPageSize)
    : PAYMENTS_DEFAULT_PAGE_SIZE;
}

export function parsePaymentsSort(value: string | null): FailedPaymentSort {
  return value === "oldest" || value === "amount_desc" || value === "amount_asc" ? value : "newest";
}

export function parsePaymentsTimeRange(value: string | null): PaymentTimeRange {
  return value && isPaymentTimeRange(value) ? value : "all";
}

/** In cents, clamped to the account's range. */
export function parsePaymentsAmount(
  value: string | null,
  floorCents: number,
  ceilingCents: number,
): number | null {
  if (!value) return null;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return null;
  return Math.min(Math.max(n, floorCents), ceilingCents);
}

export function amountSliderStep(currency: string): number {
  return 10 * 10 ** currencyExponent(currency);
}

export const DECLINE_CATEGORY_WORDS: Record<string, string> = {
  soft: "Soft",
  network: "Network",
  expired: "Expired",
  fraud: "Fraud",
  revoked: "Revoked",
  unknown: "Unknown",
};

export function declineWord(category: string): string {
  return DECLINE_CATEGORY_WORDS[category] ?? category;
}

export function sliderAmount(
  minor: number,
  currency: string,
  isMax = false,
  absoluteMax = 0,
): string {
  if (isMax && minor >= absoluteMax) return `${formatMoneyShort(absoluteMax, currency)}+`;
  return formatMoneyShort(minor, currency);
}

export const BULK_RESULT_DISMISS_MS = 3000;

/**
 * Only a fully successful result clears itself: a failure list that vanishes on a timer fails WCAG 2.2.1.
 */
export function bulkResultClearsItself(
  bulk: { results?: readonly { ok: boolean }[]; refused?: unknown } | null | undefined,
): boolean {
  if (!bulk || bulk.refused !== undefined || !bulk.results) return false;
  return bulk.results.every((r) => r.ok);
}

const BULK_RESULT_LABELS: Record<string, string> = {
  trigger: "Triggered",
  mark_recovered: "Marked recovered",
  cancel: "Canceled",
};

export function bulkResultLine(intent: string, results: readonly { ok: boolean }[]): string {
  const ok = results.filter((r) => r.ok).length;
  const failed = results.length - ok;
  const label = BULK_RESULT_LABELS[intent] ?? intent;
  return `${label}: ${ok} succeeded${failed > 0 ? `, ${failed} failed` : ""}`;
}
