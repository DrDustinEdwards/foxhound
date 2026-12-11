// The one money-total path (CLAUDE.md, Money writes): sum per currency, never across currencies, or yen is added to dollars under the
// first row's label. Client-safe: no server imports.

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

/** Per-currency totals side by side, each in its own currency, never added together; a zero line is left out. With
 *  nothing left it is `none`, else zero in `currency` (or the first row's). */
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

/** Per-currency totals ordered by currency code (as /intelligence does), so a figure's lines do not move with Stripe's row order. */
export function byCurrencyCode(a: { currency: string }, b: { currency: string }): number {
  return a.currency.localeCompare(b.currency);
}

/** Totals per currency in currency-code order, a zero total left out. Empty when there is no money at all. */
export function nonZeroTotals(rows: readonly CurrencyAmount[]): CurrencyAmount[] {
  return groupSumByCurrency(rows)
    .filter((t) => t.cents !== 0)
    .sort(byCurrencyCode);
}
