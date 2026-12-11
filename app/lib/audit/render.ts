import type { AuditResult, FailedPaymentsScope, MoneyTotals, ScopeOutcome } from "./types";

import type { AuditRunRow } from "./persist.server";
import { formatMoneyShort } from "@dustinedwards/site-runtime/money";
import { nonZeroTotals } from "~/lib/money/totals";

/** Failed payments of one kind, as a surface renders them. */
export interface FailedPaymentsView {
  count: number;
  totals: MoneyTotals;
  byCategory: Record<string, MoneyTotals>;
}

/**
 * What a surface renders, from EITHER source.
 *
 * A live run has none: it may never be stored at all.
 */
export interface AuditRunView {
  runAt: Date;
  lookbackDays: number;
  currency: string;
  summary: string | null;
  /** Stripe lists cut short at the row cap: the figures drawn from them are a lower bound. */
  truncatedReads: string[];
  failedInvoices: FailedPaymentsView | null;
  /** Null when the scope was not read, and also on a run that never measured it (oneTimePaymentsMeasured). */
  failedOneTimePayments: FailedPaymentsView | null;
  /** False on a run stored before the audit read one-time payments: "not measured", never a zero or a failed read. */
  oneTimePaymentsMeasured: boolean;
  expiringCards: {
    count: number;
    mrrAtRisk: MoneyTotals;
    expiresByMonth: Record<string, number>;
  } | null;
  pastDueSubscriptions: { count: number; totals: MoneyTotals } | null;
  cardUpdater: {
    eventsInWindow: number;
    expiredCardDeclinesInWindow: number;
    advisory: string | null;
  } | null;
  disputes: {
    open: { count: number; totals: MoneyTotals };
    acceptedWithoutFighting: { count: number; totals: MoneyTotals };
    historical: { won: number; lost: number };
  } | null;
  health: {
    mrr: MoneyTotals;
    arr: MoneyTotals;
    activeSubscriptionsCount: number;
    voluntaryChurnRateBps: number;
    involuntaryChurnRateBps: number;
  } | null;
}

/** A run that was stored, and therefore has an id to link to. */
export interface StoredAuditRun extends AuditRunView {
  id: string;
}

/**
 * A scope's data, or null when the scope could not be read. The in-memory twin
 * of the NULL column, so both producers say "unknown" the same way.
 */
function live<T>(scope: ScopeOutcome<T>): T | null {
  return scope.ok ? scope.data : null;
}

function failedView(scope: ScopeOutcome<FailedPaymentsScope>): FailedPaymentsView | null {
  const failed = live(scope);
  if (failed === null) return null;
  return { count: failed.count, totals: failed.totals, byCategory: failed.byCategoryTotals };
}

/** Map an in-memory result to the render shape, for the live page. */
export function toAuditRunView(result: AuditResult, summary: string | null): AuditRunView {
  const cardUpdater = live(result.cardUpdater);
  const expiring = live(result.expiringCards);
  const pastDue = live(result.pastDueSubscriptions);
  const disputes = live(result.disputes);
  const health = live(result.health);
  return {
    runAt: result.meta.ranAt,
    lookbackDays: result.meta.lookbackDays,
    currency: result.meta.currency,
    summary,
    truncatedReads: result.meta.truncatedReads,
    failedInvoices: failedView(result.failedInvoices),
    failedOneTimePayments: failedView(result.failedOneTimePayments),
    oneTimePaymentsMeasured: true,
    expiringCards:
      expiring === null
        ? null
        : {
            count: expiring.count,
            mrrAtRisk: expiring.mrrAtRiskTotals,
            expiresByMonth: expiring.expiresByMonth,
          },
    pastDueSubscriptions:
      pastDue === null ? null : { count: pastDue.count, totals: pastDue.totals },
    cardUpdater:
      cardUpdater === null
        ? null
        : {
            eventsInWindow: cardUpdater.eventsInWindow,
            expiredCardDeclinesInWindow: cardUpdater.expiredCardDeclinesInWindow,
            advisory: cardUpdater.advisory,
          },
    disputes:
      disputes === null
        ? null
        : {
            open: { count: disputes.open.count, totals: disputes.open.totals },
            acceptedWithoutFighting: {
              count: disputes.acceptedWithoutFighting.count,
              totals: disputes.acceptedWithoutFighting.totals,
            },
            historical: disputes.historical,
          },
    health:
      health === null
        ? null
        : {
            mrr: health.mrrTotals,
            arr: health.arrTotals,
            activeSubscriptionsCount: health.activeSubscriptionsCount,
            voluntaryChurnRateBps: health.voluntaryChurnRateBps,
            involuntaryChurnRateBps: health.involuntaryChurnRateBps,
          },
  };
}

/** A record of numbers from stored JSON, dropping anything that is not one. */
function numberMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "number") out[key] = value;
  }
  return out;
}

/** Totals from stored JSON, dropping any entry that is not one. */
function totalsFrom(raw: unknown): MoneyTotals | null {
  if (!Array.isArray(raw)) return null;
  return raw.filter(
    (t): t is { currency: string; cents: number } =>
      !!t && typeof t === "object" && typeof t.currency === "string" && typeof t.cents === "number",
  );
}

/**
 * A stored figure per currency: the money_by_currency entry when the run has
 * one, else the run's one total in its one currency, as it was stored.
 */
function storedTotals(perCurrency: unknown, cents: number | null, currency: string): MoneyTotals {
  return totalsFrom(perCurrency) ?? (cents ? [{ currency, cents }] : []);
}

/**
 * Map a stored row to the render shape.
 *
 * Each scope picks one column that is NULL exactly when the scope failed and
 * never otherwise, and the whole scope stands or falls on it.
 */
export function toStoredAuditRun(row: AuditRunRow): StoredAuditRun {
  const currency = row.currency ?? "usd";
  const money = row.moneyByCurrency;
  const breakdown = money?.declineBreakdown ?? null;
  const oneTime = money?.failedOneTimePayments;
  return {
    id: row.id,
    runAt: row.runAt,
    lookbackDays: row.lookbackDays,
    currency,
    summary: row.aiSummary,
    truncatedReads: money?.truncatedReads ?? [],

    failedInvoices:
      row.failedInvoicesCount === null
        ? null
        : {
            count: row.failedInvoicesCount,
            totals: storedTotals(money?.failedInvoices, row.failedInvoicesCents, currency),
            byCategory: Object.fromEntries(
              Object.entries(numberMap(row.declineBreakdown)).map(([key, cents]) => [
                key,
                storedTotals(breakdown?.[key], cents, currency),
              ]),
            ),
          },

    failedOneTimePayments: oneTime
      ? {
          count: oneTime.count,
          totals: totalsFrom(oneTime.totals) ?? [],
          byCategory: Object.fromEntries(
            Object.entries(oneTime.byCategory ?? {}).map(([key, totals]) => [
              key,
              totalsFrom(totals) ?? [],
            ]),
          ),
        }
      : null,
    oneTimePaymentsMeasured: oneTime !== undefined,

    expiringCards:
      row.expiringCardsCount === null
        ? null
        : {
            count: row.expiringCardsCount,
            mrrAtRisk: storedTotals(money?.expiringCardsMrr, row.expiringCardsMrrCents, currency),
            expiresByMonth: numberMap(row.expiresByMonth),
          },

    pastDueSubscriptions:
      row.pastDueSubscriptionsCount === null
        ? null
        : {
            count: row.pastDueSubscriptionsCount,
            totals: storedTotals(
              money?.pastDueSubscriptions,
              row.pastDueSubscriptionsCents,
              currency,
            ),
          },

    cardUpdater:
      row.cardUpdaterEventsInWindow === null
        ? null
        : {
            eventsInWindow: row.cardUpdaterEventsInWindow,
            expiredCardDeclinesInWindow: row.cardUpdaterExpiredDeclinesInWindow ?? 0,
            advisory: row.cardUpdaterAdvisory,
          },

    disputes:
      row.openDisputesCount === null
        ? null
        : {
            open: {
              count: row.openDisputesCount,
              totals: storedTotals(money?.openDisputes, row.openDisputesCents, currency),
            },
            acceptedWithoutFighting: {
              count: row.disputesAcceptedCount ?? 0,
              totals: storedTotals(money?.disputesAccepted, row.disputesAcceptedCents, currency),
            },
            historical: {
              won: row.disputesWon ?? 0,
              lost: row.disputesLost ?? 0,
            },
          },

    health:
      row.mrrCents === null
        ? null
        : {
            mrr: storedTotals(money?.mrr, row.mrrCents, currency),
            arr: storedTotals(money?.arr, row.arrCents, currency),
            activeSubscriptionsCount: row.activeSubscriptionsCount ?? 0,
            voluntaryChurnRateBps: row.voluntaryChurnRateBps ?? 0,
            involuntaryChurnRateBps: row.involuntaryChurnRateBps ?? 0,
          },
  };
}

/** The one sentence every surface uses for a scope that was not read. */
export const SCOPE_UNREAD = "Could not be read on this run.";

/** The one sentence for a scope a run was stored before the audit measured. */
export const SCOPE_UNMEASURED = "Not measured on this run.";

/**
 * The money a run counts as failed and unpaid, per currency: its failed invoices and its failed one-time payments,
 * added within each currency only. A scope that was not read or not measured adds nothing.
 */
export function failedPaymentTotals(
  run: Pick<AuditRunView, "failedInvoices" | "failedOneTimePayments">,
): MoneyTotals {
  return nonZeroTotals([
    ...(run.failedInvoices?.totals ?? []),
    ...(run.failedOneTimePayments?.totals ?? []),
  ]);
}

/**
 * A figure's display lines, one per currency in its totals' order. No money at
 * all reads as a zero in the run's currency, which is what a single-currency
 * run always showed.
 */
export function formatTotals(
  totals: readonly { currency: string; cents: number }[],
  runCurrency: string,
): string[] {
  if (totals.length === 0) return [formatMoneyShort(0, runCurrency)];
  return totals.map((t) => formatMoneyShort(t.cents, t.currency));
}

/** Whether a figure carries any money above zero. */
export function anyAbove(totals: readonly { cents: number }[]): boolean {
  return totals.some((t) => t.cents > 0);
}
