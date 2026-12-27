import { Box } from "@stripe/ui-extension-sdk/ui";

import type { Amount } from "../../../app/lib/stripe-app/panel-types";

/** `cents` is the currency's minor unit (whole yen for JPY). */
export function formatAmount({ currency, cents }: Amount, locale?: string): string {
  const format = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.toUpperCase(),
  });
  return format.format(cents / 10 ** format.resolvedOptions().maximumFractionDigits!);
}

export function formatAmounts(amounts: Amount[], locale?: string): string {
  return amounts.length === 0 ? "None" : amounts.map((a) => formatAmount(a, locale)).join(", ");
}

/** Stripe's review requirements set the form ("Jan 3, 2021"), so the locale is fixed. */
export const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function Figure({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <Box css={{ stack: "y", rowGap: "xxsmall" }}>
      <Box css={{ font: "caption", color: "secondary" }}>{label}</Box>
      <Box css={{ font: "heading" }}>{value}</Box>
      {note ? <Box css={{ font: "caption", color: "secondary" }}>{note}</Box> : null}
    </Box>
  );
}
