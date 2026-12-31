import { groupSumByCurrency, type CurrencyAmount } from "~/lib/money/totals";
import { and, asc, eq, gte } from "drizzle-orm";

import { getBillableRecoveries } from "~/db/billable";
import { byAccountActive } from "~/db/scope";
import type { Db } from "~/db";
import { failedPayments, mrrSnapshots, recoveredPayments } from "~/db";
import { recoveryFeeCents, unrefundedCents } from "~/lib/billing/fees";
import { DAY_MS } from "~/lib/constants";
import { inLatestCurrency, rollUpByMonth } from "~/lib/intelligence/mrr";
import { countOtherCurrencySubscriptions, isMrrIncomplete } from "~/lib/intelligence/trends.server";
import { percent } from "capsomer/behavior/meter";

// Account-scoped, read-only. "Fee owed" reuses the billing run's billable predicate and fee function, never re-derives them.

export interface RecoveryStats {
  activeFailedCount: number;
  totalFailedCount: number;
  recoveredCount: number;
  /** null when there is no failure history yet (a zero state, not a 0%). */
  recoveryRatePct: number | null;
  revenueRecovered: CurrencyAmount[];
  /** The billable subset that feeOwed is the fee on. */
  billableRevenue: CurrencyAmount[];
  feeOwed: CurrencyAmount[];
}

/** Renewal noise is excluded from both sides of the rate. */
export function recoveryFunnel(failures: { status: string; isRenewalNoise: boolean }[]) {
  const countable = failures.filter((f) => !f.isRenewalNoise);
  const totalFailedCount = countable.length;
  const recoveredCount = countable.filter((f) => f.status === "recovered").length;
  return {
    activeFailedCount: countable.filter((f) => f.status === "active").length,
    totalFailedCount,
    recoveredCount,
    recoveryRatePct: totalFailedCount > 0 ? percent(recoveredCount, totalFailedCount) : null,
  };
}

export async function getRecoveryStats(
  db: Db,
  accountId: string,
  nowMs: number,
): Promise<RecoveryStats> {
  const [failures, recovered, billable] = await Promise.all([
    db
      .select({ status: failedPayments.status, isRenewalNoise: failedPayments.isRenewalNoise })
      .from(failedPayments)
      .where(byAccountActive(failedPayments.accountId, failedPayments.deletedAt, accountId)),
    db
      .select({ currency: recoveredPayments.currency, amountCents: recoveredPayments.amountCents })
      .from(recoveredPayments)
      .where(byAccountActive(recoveredPayments.accountId, recoveredPayments.deletedAt, accountId)),
    getBillableRecoveries(db, accountId, nowMs),
  ]);

  const feeRows = billable.map((r) => ({
    currency: r.currency,
    cents: recoveryFeeCents(unrefundedCents(r.amountCents, r.refundedCents)),
  }));

  return {
    ...recoveryFunnel(failures),
    revenueRecovered: groupSumByCurrency(
      recovered.map((r) => ({ currency: r.currency, cents: r.amountCents })),
    ),
    billableRevenue: groupSumByCurrency(
      billable.map((r) => ({ currency: r.currency, cents: r.amountCents })),
    ),
    feeOwed: groupSumByCurrency(feeRows),
  };
}

type MrrSnapshotRow = typeof mrrSnapshots.$inferSelect;

export interface MrrAnalytics {
  /** This month so far (rollUpByMonth). */
  latest: MrrSnapshotRow | null;
  /** One per month, oldest first. */
  trend: MrrSnapshotRow[];
  incomplete: boolean;
  /** Live subscriptions in another currency, which these figures leave out. */
  otherCurrencySubscriptions: number;
}

const MRR_TREND_MONTHS = 12;

/** Daily rows rolled up into months; the window reaches further back so the oldest month has its starting MRR. */
export async function getMrrAnalytics(
  db: Db,
  accountId: string,
  nowMs: number = Date.now(),
): Promise<MrrAnalytics> {
  const now = new Date(nowMs);
  const from = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (MRR_TREND_MONTHS - 1), 1),
  );
  const [rows, incomplete, otherCurrencySubscriptions] = await Promise.all([
    db
      .select()
      .from(mrrSnapshots)
      .where(
        and(
          eq(mrrSnapshots.accountId, accountId),
          gte(mrrSnapshots.snapshotDate, new Date(from.getTime() - DAY_MS * 2)),
        ),
      )
      .orderBy(asc(mrrSnapshots.snapshotDate)),
    isMrrIncomplete(db, accountId),
    countOtherCurrencySubscriptions(db, accountId),
  ]);

  const months = rollUpByMonth(inLatestCurrency(rows)).filter((m) => m.snapshotDate >= from);
  return {
    latest: months[months.length - 1] ?? null,
    trend: months,
    incomplete,
    otherCurrencySubscriptions,
  };
}
