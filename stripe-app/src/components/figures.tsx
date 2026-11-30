import { Box } from "@stripe/ui-extension-sdk/ui";

import type { Amount } from "../lib/foxhound";

/** One currency's amount in its own minor unit (cents, or whole yen), formatted for the Dashboard's locale. */
export function formatAmount({ currency, cents }: Amount, locale?: string): string {
  const format = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.toUpperCase(),
  });
  return format.format(cents / 10 ** format.resolvedOptions().maximumFractionDigits!);
}

/** Every currency's amount, joined; none reads as nothing yet. */
export function formatAmounts(amounts: Amount[], locale?: string): string {
  return amounts.length === 0 ? "None" : amounts.map((a) => formatAmount(a, locale)).join(", ");
}

/** A date the backend sent (ISO 8601), as the Dashboard user reads dates. */
export const formatDate = (iso: string, locale?: string) =>
  new Date(iso).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A labeled figure: the label small, the value large, and an optional note under it. */
export function Figure({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <Box css={{ stack: "y", rowGap: "xxsmall" }}>
      <Box css={{ font: "caption", color: "secondary" }}>{label}</Box>
      <Box css={{ font: "heading" }}>{value}</Box>
      {note ? <Box css={{ font: "caption", color: "secondary" }}>{note}</Box> : null}
    </Box>
  );
}
