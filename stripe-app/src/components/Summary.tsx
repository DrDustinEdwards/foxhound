import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Box } from "@stripe/ui-extension-sdk/ui";

import { fetchSummary } from "../lib/foxhound";
import { Fetched } from "./Fetched";
import { Figure, formatAmounts, plural } from "./figures";

/** The linked account's headline figures, fetched once per caller: the numbers Foxhound's console shows. */
export function Summary({ context }: { context: ExtensionContextValue }) {
  const locale = context.userContext.locale;
  return (
    <Fetched context={context} load={fetchSummary}>
      {(s) => (
        <Box css={{ stack: "y", rowGap: "medium" }}>
          <Figure
            label="Recovered this month"
            value={formatAmounts(s.recoveredThisMonth, locale)}
          />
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
      )}
    </Fetched>
  );
}
