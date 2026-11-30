import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Banner, Box, Spinner } from "@stripe/ui-extension-sdk/ui";
import { useEffect, useState } from "react";

import { fetchSummary, FoxhoundError, type Amount, type FoxhoundSummary } from "../lib/foxhound";
import { refusalMessage } from "./LinkPanel";

/** One currency's amount in its own minor unit (cents, or whole yen), formatted for the Dashboard's locale. */
function formatAmount({ currency, cents }: Amount, locale?: string): string {
  const format = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.toUpperCase(),
  });
  return format.format(cents / 10 ** format.resolvedOptions().maximumFractionDigits!);
}

/** Every currency's amount, joined; none reads as nothing yet. */
function formatAmounts(amounts: Amount[], locale?: string): string {
  return amounts.length === 0 ? "None" : amounts.map((a) => formatAmount(a, locale)).join(", ");
}

function Figure({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <Box css={{ stack: "y", rowGap: "xxsmall" }}>
      <Box css={{ font: "caption", color: "secondary" }}>{label}</Box>
      <Box css={{ font: "heading" }}>{value}</Box>
      {note ? <Box css={{ font: "caption", color: "secondary" }}>{note}</Box> : null}
    </Box>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

type Loaded =
  | { kind: "loading" }
  | { kind: "ready"; summary: FoxhoundSummary }
  | { kind: "failed"; error: FoxhoundError };

/** The linked account's headline figures, fetched once per caller: the numbers Foxhound's console shows. */
export function Summary({ context }: { context: ExtensionContextValue }) {
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const key = `${context.environment.mode}:${context.userContext.id}:${context.userContext.account.id}`;

  useEffect(() => {
    fetchSummary(context).then(
      (summary) => setLoaded({ kind: "ready", summary }),
      (err: unknown) =>
        setLoaded({
          kind: "failed",
          error: err instanceof FoxhoundError ? err : new FoxhoundError("unreachable"),
        }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key names the caller; a new context object for the same caller is no new fetch.
  }, [key]);

  if (loaded.kind === "loading") return <Spinner />;
  if (loaded.kind === "failed")
    return <Banner type="caution" title={refusalMessage(loaded.error)} />;
  const s = loaded.summary;
  const locale = context.userContext.locale;
  return (
    <Box css={{ stack: "y", rowGap: "medium" }}>
      <Figure label="Recovered this month" value={formatAmounts(s.recoveredThisMonth, locale)} />
      <Figure
        label="Recovery rate"
        value={s.recoveryRatePct === null ? "No failed payments yet" : `${s.recoveryRatePct}%`}
      />
      <Figure
        label="At risk now"
        value={formatAmounts(s.atRisk, locale)}
        note={plural(s.activeSequenceCount, "payment in recovery", "payments in recovery")}
      />
      <Figure
        label="Open disputes"
        value={String(s.openDisputeCount)}
        note={
          s.disputesDueSoonCount > 0
            ? `${s.disputesDueSoonCount} due within ${s.disputesDueSoonHours} hours`
            : undefined
        }
      />
    </Box>
  );
}
