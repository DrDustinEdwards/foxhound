// Pure stats for the /disputes stat cards. Money is returned as per-currency parts, never summed here: totals go
// through groupSumByCurrency.

import type { CurrencyAmount } from "~/lib/money/totals";
import { SUBMITTED_EXTERNALLY, isDisputeResolved } from "./labels";
import { percent } from "capsomer/behavior/meter";

export interface DisputeStatsInput {
  state: string;
  amountCents: number;
  currency: string;
  submittedAt: Date | null;
  submittedBy: string | null;
}

export interface DisputeStats {
  /** Disputes not yet resolved either way. */
  openCount: number;
  /** The disputed amount of each open dispute, in its own currency. */
  atStakeParts: CurrencyAmount[];
  submittedByFoxhoundCount: number;
  wonCount: number;
  lostCount: number;
  /** Null when nothing has resolved: a 0% win rate is a different claim. */
  winRatePct: number | null;
}

/**
 * One state, currency and submitter, with count and total amount.
 */
export interface DisputeStatGroup {
  state: string;
  currency: string;
  foxhoundSubmitted: boolean;
  count: number;
  amountCents: number;
}

/**
 * submitted_at is written only once Stripe accepts a Foxhound submission; submitted_by merchant_or_stripe says
 * someone else sent it.
 */
export function submittedByFoxhound(row: Pick<DisputeStatsInput, "submittedAt" | "submittedBy">) {
  return row.submittedAt !== null && row.submittedBy !== SUBMITTED_EXTERNALLY;
}

export function computeDisputeStats(rows: DisputeStatsInput[]): DisputeStats {
  return computeDisputeStatsFromGroups(
    rows.map((row) => ({
      state: row.state,
      currency: row.currency,
      foxhoundSubmitted: submittedByFoxhound(row),
      count: 1,
      amountCents: row.amountCents,
    })),
  );
}

export function computeDisputeStatsFromGroups(groups: DisputeStatGroup[]): DisputeStats {
  let openCount = 0;
  const atStakeParts: CurrencyAmount[] = [];
  let submittedByFoxhoundCount = 0;
  let wonCount = 0;
  let lostCount = 0;

  for (const group of groups) {
    if (group.foxhoundSubmitted) submittedByFoxhoundCount += group.count;
    if (!isDisputeResolved(group.state)) {
      openCount += group.count;
      atStakeParts.push({ currency: group.currency, cents: group.amountCents });
    } else if (group.state === "resolved_won") {
      wonCount += group.count;
    } else if (group.state === "resolved_lost") {
      lostCount += group.count;
    }
  }

  const resolvedCount = wonCount + lostCount;
  return {
    openCount,
    atStakeParts,
    submittedByFoxhoundCount,
    wonCount,
    lostCount,
    winRatePct: resolvedCount > 0 ? percent(wonCount, resolvedCount) : null,
  };
}

/**
 * Shared with the /product/disputes preview: a dash until something resolves, never a 0%.
 */
export function winRateCard(stats: Pick<DisputeStats, "wonCount" | "lostCount" | "winRatePct">): {
  value: string;
  subtext: string;
} {
  if (stats.winRatePct === null) return { value: "-", subtext: "No disputes resolved yet" };
  return {
    value: `${stats.winRatePct}%`,
    subtext: `${stats.wonCount} won of ${stats.wonCount + stats.lostCount} resolved`,
  };
}
