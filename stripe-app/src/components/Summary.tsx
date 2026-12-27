import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Banner, Box, Link } from "@stripe/ui-extension-sdk/ui";

import { accountPage, fetchSummary } from "../lib/foxhound";
import { Fetched } from "./Fetched";
import { Figure, formatAmounts, plural } from "./figures";

/** The linked account's headline figures, fetched once per caller: the numbers Foxhound's console shows. */
export function Summary({
  context,
  accountId,
}: {
  context: ExtensionContextValue;
  accountId: string;
}) {
  const locale = context.userContext.locale;
  return (
    <Fetched context={context} load={fetchSummary}>
      {(s) => (
        <Box css={{ stack: "y", rowGap: "medium" }}>
          {s.recoveryOff ? (
            <Banner
              type="caution"
              title="Recovery is off"
              description="No customer is emailed and no card is retried."
              actions={
                <Link href={accountPage(accountId, "/setup")} target="_blank" external>
                  Set up recovery
                </Link>
              }
            />
          ) : null}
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
