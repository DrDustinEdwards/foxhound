import { percent } from "capsomer/behavior/meter";
// MRR movements come from diffing each customer's MRR against the value customer_context held before this run.
// A first sync has no prior state, so movements are zero rather than fabricated churn or expansion.

/** values[i] is a 0-100 share per column (months since the cohort started). Stored as JSON on mrr_snapshots. */
export interface CohortRow {
  label: string;
  values: number[];
}

/** A JSON column's shape is not fixed by the schema. */
export function isCohortRows(value: unknown): value is CohortRow[] {
  return (
    Array.isArray(value) &&
    value.every(
      (r) =>
        typeof r === "object" &&
        r !== null &&
        typeof (r as CohortRow).label === "string" &&
        Array.isArray((r as CohortRow).values) &&
        (r as CohortRow).values.every((v) => typeof v === "number"),
    )
  );
}

export type ChurnReason = "voluntary" | "involuntary" | null;

/** Shared by the daily sync and the audit. */
export function churnReasonOf(cancellationReason: string | null | undefined): ChurnReason {
  if (!cancellationReason) return null;
  return cancellationReason === "payment_failed" || cancellationReason === "payment_disputed"
    ? "involuntary"
    : "voluntary";
}

export interface CustomerMrrPoint {
  stripeCustomerId: string;
  mrrCents: number;
  planName: string | null;
  cohortKey: string;
  churnReason?: ChurnReason;
}

export interface MrrMovements {
  totalMrrCents: number;
  newMrrCents: number;
  expansionMrrCents: number;
  contractionMrrCents: number;
  churnMrrCents: number;
  reactivationMrrCents: number;
  activeCustomersCount: number;
  newCustomersCount: number;
  churnedCustomersCount: number;
  voluntaryChurnRateBps: number | null;
  involuntaryChurnRateBps: number | null;
  netRevenueRetentionBps: number | null;
  grossRevenueRetentionBps: number | null;
}

function bps(part: number, whole: number): number {
  return Math.round((part / whole) * 10000);
}

/**
 * `priorByCustomer` is null on a first sync. Otherwise it is customer_context's MRR before this run: absent means
 * "new", present with 0 means a row with no active subscription. A prior customer absent from `current` churned.
 */
export function computeMrrMovements(
  priorByCustomer: Map<string, number> | null,
  current: CustomerMrrPoint[],
): MrrMovements {
  const totalMrrCents = current.reduce((sum, c) => sum + c.mrrCents, 0);
  const activeCustomersCount = current.filter((c) => c.mrrCents > 0).length;

  if (priorByCustomer === null) {
    return {
      totalMrrCents,
      newMrrCents: 0,
      expansionMrrCents: 0,
      contractionMrrCents: 0,
      churnMrrCents: 0,
      reactivationMrrCents: 0,
      activeCustomersCount,
      newCustomersCount: 0,
      churnedCustomersCount: 0,
      voluntaryChurnRateBps: null,
      involuntaryChurnRateBps: null,
      netRevenueRetentionBps: null,
      grossRevenueRetentionBps: null,
    };
  }

  let newMrrCents = 0;
  let expansionMrrCents = 0;
  let contractionMrrCents = 0;
  let churnMrrCents = 0;
  let reactivationMrrCents = 0;
  let newCustomersCount = 0;
  let churnedCustomersCount = 0;
  let voluntaryChurnCents = 0;
  let involuntaryChurnCents = 0;
  let priorTotalMrrCents = 0;
  for (const cents of priorByCustomer.values()) priorTotalMrrCents += cents;

  const visited = new Set<string>();
  for (const c of current) {
    visited.add(c.stripeCustomerId);
    const hadRow = priorByCustomer.has(c.stripeCustomerId);
    const prior = priorByCustomer.get(c.stripeCustomerId) ?? 0;

    if (!hadRow) {
      if (c.mrrCents > 0) {
        newMrrCents += c.mrrCents;
        newCustomersCount += 1;
      }
      continue;
    }
    if (prior === 0 && c.mrrCents > 0) {
      reactivationMrrCents += c.mrrCents;
    } else if (prior > 0 && c.mrrCents === 0) {
      churnMrrCents += prior;
      churnedCustomersCount += 1;
      if (c.churnReason === "voluntary") voluntaryChurnCents += prior;
      else if (c.churnReason === "involuntary") involuntaryChurnCents += prior;
    } else if (prior > 0 && c.mrrCents > prior) {
      expansionMrrCents += c.mrrCents - prior;
    } else if (prior > 0 && c.mrrCents < prior && c.mrrCents > 0) {
      contractionMrrCents += prior - c.mrrCents;
    }
  }

  // Never returned by the enumeration (deleted or vanished): churned, reason unknown.
  for (const [stripeCustomerId, prior] of priorByCustomer) {
    if (visited.has(stripeCustomerId) || prior <= 0) continue;
    churnMrrCents += prior;
    churnedCustomersCount += 1;
  }

  return {
    totalMrrCents,
    newMrrCents,
    expansionMrrCents,
    contractionMrrCents,
    churnMrrCents,
    reactivationMrrCents,
    activeCustomersCount,
    newCustomersCount,
    churnedCustomersCount,
    voluntaryChurnRateBps:
      priorTotalMrrCents > 0 ? bps(voluntaryChurnCents, priorTotalMrrCents) : null,
    involuntaryChurnRateBps:
      priorTotalMrrCents > 0 ? bps(involuntaryChurnCents, priorTotalMrrCents) : null,
    netRevenueRetentionBps:
      priorTotalMrrCents > 0
        ? bps(
            priorTotalMrrCents + expansionMrrCents - contractionMrrCents - churnMrrCents,
            priorTotalMrrCents,
          )
        : null,
    grossRevenueRetentionBps:
      priorTotalMrrCents > 0
        ? bps(priorTotalMrrCents - contractionMrrCents - churnMrrCents, priorTotalMrrCents)
        : null,
  };
}

export function buildPlanBreakdown(current: CustomerMrrPoint[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of current) {
    if (c.mrrCents <= 0) continue;
    const key = c.planName ?? "unknown";
    out[key] = (out[key] ?? 0) + c.mrrCents;
  }
  return out;
}

/** A single "retention now" column per signup cohort; a decay curve needs months of history. */
function buildCohortBreakdown(current: CustomerMrrPoint[]): CohortRow[] {
  const totalByCohort = new Map<string, number>();
  const activeByCohort = new Map<string, number>();
  for (const c of current) {
    totalByCohort.set(c.cohortKey, (totalByCohort.get(c.cohortKey) ?? 0) + 1);
    if (c.mrrCents > 0) activeByCohort.set(c.cohortKey, (activeByCohort.get(c.cohortKey) ?? 0) + 1);
  }
  return [...totalByCohort.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([cohortKey, total]) => ({
      label: cohortKey,
      values: [percent(activeByCohort.get(cohortKey) ?? 0, total)],
    }));
}

export interface MrrSnapshotFields extends MrrMovements {
  perPlanBreakdown: Record<string, number>;
  perCohortBreakdown: CohortRow[];
  /** Always {}: nothing tracks acquisition channel yet. */
  perChannelBreakdown: Record<string, number>;
}

/** Without id, accountId, snapshotDate, currency and createdAt. */
export function buildMrrSnapshotFields(
  priorByCustomer: Map<string, number> | null,
  current: CustomerMrrPoint[],
): MrrSnapshotFields {
  return {
    ...computeMrrMovements(priorByCustomer, current),
    perPlanBreakdown: buildPlanBreakdown(current),
    perCohortBreakdown: buildCohortBreakdown(current),
    perChannelBreakdown: {},
  };
}

export interface DailyMrrRow {
  snapshotDate: Date;
  totalMrrCents: number;
  newMrrCents: number;
  expansionMrrCents: number;
  contractionMrrCents: number;
  churnMrrCents: number;
  reactivationMrrCents: number;
  newCustomersCount: number;
  churnedCustomersCount: number;
  voluntaryChurnRateBps: number | null;
  involuntaryChurnRateBps: number | null;
  netRevenueRetentionBps: number | null;
  grossRevenueRetentionBps: number | null;
}

/** Consecutive rows as one: the last row, movements and counts summed, rates against `start`, the MRR they began at (a
 *  row's churned cents are its rate times the previous total). Unknown starting MRR keeps null rates. */
function mergeRows<T extends DailyMrrRow>(rowsAsc: readonly T[], start: number | null): T {
  const sum = {
    new: 0,
    exp: 0,
    contr: 0,
    churn: 0,
    react: 0,
    newCust: 0,
    churnedCust: 0,
    vol: 0,
    invol: 0,
  };
  let prior = start ?? 0;
  for (const r of rowsAsc) {
    sum.new += r.newMrrCents;
    sum.exp += r.expansionMrrCents;
    sum.contr += r.contractionMrrCents;
    sum.churn += r.churnMrrCents;
    sum.react += r.reactivationMrrCents;
    sum.newCust += r.newCustomersCount;
    sum.churnedCust += r.churnedCustomersCount;
    sum.vol += ((r.voluntaryChurnRateBps ?? 0) * prior) / 10000;
    sum.invol += ((r.involuntaryChurnRateBps ?? 0) * prior) / 10000;
    prior = r.totalMrrCents;
  }
  const known = start !== null && start > 0;
  return {
    ...rowsAsc[rowsAsc.length - 1],
    newMrrCents: sum.new,
    expansionMrrCents: sum.exp,
    contractionMrrCents: sum.contr,
    churnMrrCents: sum.churn,
    reactivationMrrCents: sum.react,
    newCustomersCount: sum.newCust,
    churnedCustomersCount: sum.churnedCust,
    voluntaryChurnRateBps: known ? bps(sum.vol, start) : null,
    involuntaryChurnRateBps: known ? bps(sum.invol, start) : null,
    netRevenueRetentionBps: known ? bps(start + sum.exp - sum.contr - sum.churn, start) : null,
    grossRevenueRetentionBps: known ? bps(start - sum.contr - sum.churn, start) : null,
  };
}

/** A second run on one day: its movements are only since the first run, so the first run's are added. */
export function addToSameDay<T extends DailyMrrRow>(earlier: DailyMrrRow, later: T): T {
  const start =
    earlier.totalMrrCents -
    earlier.newMrrCents -
    earlier.expansionMrrCents -
    earlier.reactivationMrrCents +
    earlier.contractionMrrCents +
    earlier.churnMrrCents;
  // A first-ever snapshot has no rates, so nothing says what its day began at.
  const day = mergeRows<DailyMrrRow>(
    [earlier, later],
    earlier.netRevenueRetentionBps === null ? null : start,
  );
  return { ...later, ...day };
}

/** Drops the days before the account's currency last changed, so no chart or sum crosses currencies. */
export function inLatestCurrency<T extends { currency: string }>(rowsAsc: readonly T[]): T[] {
  return rowsAsc.filter((r) => r.currency === rowsAsc[rowsAsc.length - 1].currency);
}

/** One row per UTC month: its days merged. */
export function rollUpByMonth<T extends DailyMrrRow>(rowsAsc: readonly T[]): T[] {
  const monthOf = (d: Date) => `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
  const months: T[] = [];
  let i = 0;
  while (i < rowsAsc.length) {
    const key = monthOf(rowsAsc[i].snapshotDate);
    const start = i > 0 ? rowsAsc[i - 1].totalMrrCents : null;
    let j = i;
    while (j < rowsAsc.length && monthOf(rowsAsc[j].snapshotDate) === key) j += 1;
    months.push(mergeRows(rowsAsc.slice(i, j), start));
    i = j;
  }
  return months;
}
