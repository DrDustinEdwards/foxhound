// Totals are per currency, never across, or yen is added to dollars. Client-safe.

import { formatMoney, formatMoneyShort } from "@dustinedwards/site-runtime/money";

export interface CurrencyAmount {
  currency: string;
  cents: number;
}

export function groupSumByCurrency(rows: readonly CurrencyAmount[]): CurrencyAmount[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    totals.set(row.currency, (totals.get(row.currency) ?? 0) + row.cents);
  }
  return [...totals.entries()].map(([currency, cents]) => ({ currency, cents }));
}

/** A zero line is left out; with nothing left it is `none`, else zero in `currency` (or the first row's). */
export function formatAmounts(
  rows: readonly CurrencyAmount[],
  options: { currency?: string; none?: string; short?: boolean } = {},
): string {
  const format = options.short ? formatMoneyShort : formatMoney;
  const shown = rows.filter((r) => r.cents !== 0);
  if (shown.length === 0)
    return options.none ?? format(0, options.currency ?? rows[0]?.currency ?? "usd");
  return shown.map((r) => format(r.cents, r.currency)).join(" · ");
}

/** So a figure's lines do not move with Stripe's row order. */
export function byCurrencyCode(a: { currency: string }, b: { currency: string }): number {
  return a.currency.localeCompare(b.currency);
}

/** Currency-code order, zero totals left out. */
export function nonZeroTotals(rows: readonly CurrencyAmount[]): CurrencyAmount[] {
  return groupSumByCurrency(rows)
    .filter((t) => t.cents !== 0)
    .sort(byCurrencyCode);
}

/** accounts.currency, then USD. */
export function accountCurrencyOf(stored: string | null | undefined): string {
  return (stored ?? "usd").toLowerCase();
}

/** A code Intl refuses reads as itself. */
export function currencySign(currency: string): string {
  const code = currency.toUpperCase();
  try {
    const parts = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
    }).formatToParts(0);
    return parts.find((part) => part.type === "currency")?.value ?? code;
  } catch {
    return code;
  }
}
