import { and, eq, gte, isNull, lte, notInArray, sql, type SQL } from "drizzle-orm";

import { accounts, auditRuns, customerContext, disputes, recoveredPayments, type Db } from "~/db";
import { countRows } from "~/db/scope";
import { startOfUtcMonthMs } from "~/lib/billing/preview.server";
import { HEALTH_SCORE_AT_RISK_THRESHOLD, HOUR_MS } from "~/lib/constants";
import { SUBMITTED_OR_RESOLVED } from "~/lib/disputes/approval";
import { notAnsweredInStripe } from "~/lib/disputes/approval.server";
import { RESOLVED_DISPUTE_STATES } from "~/lib/disputes/labels";
import {
  accountCurrencyOf,
  groupSumByCurrency,
  nonZeroTotals,
  type CurrencyAmount,
} from "~/lib/money/totals";
import {
  ATTENTION_ROWS_PER_CATEGORY,
  DISPUTE_ATTENTION_LIMIT,
  DISPUTE_URGENT_HOURS,
  cardExpiryDate,
  type MrrSyncState,
  deadlinePhrase,
  expiryPhrase,
  isCardInAttentionWindow,
  isSequenceExhausted,
} from "./console";
import { listActiveFailedPayments } from "~/lib/recovery/queries.server";
import {
  listExpiringCardAlerts,
  listStepsForFailedPayments,
} from "~/lib/recovery/step-queries.server";
import { customerCurrency } from "~/lib/intelligence/recommendations.server";
import { getConnectionSummary } from "~/lib/recovery/dashboard-queries.server";

// Money is one CurrencyAmount per currency on this view.

export interface ConsoleHero {
  protectedThisMonth: CurrencyAmount[];
  recoveredAllTimeCount: number;
  atRisk: CurrencyAmount[];
  activeSequenceCount: number;
  openDisputeCount: number;
  recoveryRatePct: number | null;
}

export interface ConsoleTiles {
  stripeConnected: boolean;
  recoveredThisMonth: CurrencyAmount[];
  recoveryRatePct: number | null;
  openDisputeCount: number;
  disputesDueSoonCount: number;
  /** Empty without Intelligence. */
  highRiskMrr: CurrencyAmount[];
  highRiskCustomerCount: number;
  lastAuditAt: Date | null;
  /** The last run's failed invoices, failed one-time payments and open disputes, as the run's page shows them. */
  auditLeaking: CurrencyAmount[];
}

type AttentionTone = "urgent" | "warning" | "subtle";

export interface AttentionRow {
  key: string;
  tone: AttentionTone;
  subject: string;
  detail: string;
  emphasis: string | null;
  mrrCents: number | null;
  mrrCurrency: string | null;
  href: string | null;
  ariaLabel: string;
  product: string;
}

export interface ConsoleView {
  /** A money figure with nothing in it reads as zero in this. */
  currency: string;
  hero: ConsoleHero;
  tiles: ConsoleTiles;
  /** So the empty MRR state promises a snapshot only when one will come. */
  mrrSync: MrrSyncState;
  attention: AttentionRow[];
}

function attentionRow(
  row: Omit<AttentionRow, "emphasis" | "mrrCents" | "mrrCurrency"> &
    Partial<Pick<AttentionRow, "emphasis" | "mrrCents" | "mrrCurrency">>,
): AttentionRow {
  return { emphasis: null, mrrCents: null, mrrCurrency: null, ...row };
}

function subjectLabel(name: string | null, email: string | null): string {
  return name || email || "Customer";
}

/**
 * Added within each currency only. A run stored before money_by_currency has one figure per scope in one currency;
 * one with no recorded currency reads as USD, the engine's fallback.
 */
function auditLeaking(audit: {
  failedInvoicesCents: number | null;
  openDisputesCents: number | null;
  currency: string | null;
  moneyByCurrency: {
    failedInvoices: CurrencyAmount[] | null;
    failedOneTimePayments?: { totals: CurrencyAmount[] } | null;
    openDisputes: CurrencyAmount[] | null;
  } | null;
}): CurrencyAmount[] {
  const currency = audit.currency ?? "usd";
  const money = audit.moneyByCurrency;
  const parts = money
    ? [
        ...(money.failedInvoices ?? []),
        ...(money.failedOneTimePayments?.totals ?? []),
        ...(money.openDisputes ?? []),
      ]
    : [{ currency, cents: (audit.failedInvoicesCents ?? 0) + (audit.openDisputesCents ?? 0) }];
  const totals = nonZeroTotals(parts);
  return totals.length > 0 ? totals : [{ currency, cents: 0 }];
}

export function openDisputesWhere(accountId: string): SQL {
  return and(
    eq(disputes.accountId, accountId),
    notInArray(disputes.state, [...RESOLVED_DISPUTE_STATES]),
  ) as SQL;
}

/** Still waiting for a response: one Foxhound submitted, or one Stripe already holds a submission for, is not due. */
export function disputesDueSoonWhere(accountId: string, nowMs: number): SQL {
  return and(
    eq(disputes.accountId, accountId),
    notInArray(disputes.state, [...SUBMITTED_OR_RESOLVED]),
    notAnsweredInStripe,
    sql`${disputes.evidenceDeadline} is not null`,
    lte(disputes.evidenceDeadline, new Date(nowMs + DISPUTE_URGENT_HOURS * HOUR_MS)),
  ) as SQL;
}

export async function getConsoleView(
  db: Db,
  accountId: string,
  nowMs: number,
  recoveryRate: number | null | Promise<number | null>,
): Promise<ConsoleView> {
  // UTC month boundary, as the billing run counts a month.
  const startOfMonth = new Date(startOfUtcMonthMs(nowMs));
  const dueSoon = disputesDueSoonWhere(accountId, nowMs);

  const [
    monthRecovered,
    recoveredAllTimeCount,
    activeFailed,
    openDisputeCount,
    dueSoonCount,
    dueSoonDisputes,
    highRiskCustomers,
    personalOutreach,
    expiringCards,
    lastAudit,
    connection,
    accountRow,
  ] = await Promise.all([
    db
      .select({ cents: recoveredPayments.amountCents, currency: recoveredPayments.currency })
      .from(recoveredPayments)
      .where(
        and(
          eq(recoveredPayments.accountId, accountId),
          isNull(recoveredPayments.deletedAt),
          gte(recoveredPayments.recoveredAt, startOfMonth),
        ),
      ),
    countRows(
      db,
      recoveredPayments,
      and(eq(recoveredPayments.accountId, accountId), isNull(recoveredPayments.deletedAt)),
    ),
    listActiveFailedPayments(db, accountId),
    countRows(db, disputes, openDisputesWhere(accountId)),
    countRows(db, disputes, dueSoon),
    db
      .select({
        id: disputes.id,
        customerName: disputes.customerName,
        customerEmail: disputes.customerEmail,
        evidenceDeadline: disputes.evidenceDeadline,
      })
      .from(disputes)
      .where(dueSoon)
      .orderBy(disputes.evidenceDeadline)
      .limit(DISPUTE_ATTENTION_LIMIT),
    db
      .select({
        mrrContributionCents: customerContext.mrrContributionCents,
        currency: customerCurrency,
      })
      .from(customerContext)
      .where(
        and(
          eq(customerContext.accountId, accountId),
          sql`${customerContext.healthScore} is not null`,
          sql`${customerContext.healthScore} < ${HEALTH_SCORE_AT_RISK_THRESHOLD}`,
        ),
      ),
    db
      .select({
        stripeCustomerId: customerContext.stripeCustomerId,
        customerName: customerContext.customerName,
        customerEmail: customerContext.customerEmail,
        mrrContributionCents: customerContext.mrrContributionCents,
        currency: customerCurrency,
      })
      .from(customerContext)
      .where(
        and(
          eq(customerContext.accountId, accountId),
          eq(customerContext.recommendedAction, "personal_outreach"),
        ),
      )
      .orderBy(sql`${customerContext.mrrContributionCents} desc`)
      .limit(ATTENTION_ROWS_PER_CATEGORY),
    listExpiringCardAlerts(db, accountId),
    db
      .select({
        runAt: auditRuns.runAt,
        failedInvoicesCents: auditRuns.failedInvoicesCents,
        openDisputesCents: auditRuns.openDisputesCents,
        currency: auditRuns.currency,
        moneyByCurrency: auditRuns.moneyByCurrency,
      })
      .from(auditRuns)
      .where(eq(auditRuns.accountId, accountId))
      .orderBy(sql`${auditRuns.runAt} desc`)
      .limit(1),
    getConnectionSummary(db, accountId),
    db
      .select({
        processingPaused: accounts.processingPaused,
        cancelledAt: accounts.cancelledAt,
        currency: accounts.currency,
      })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1),
  ]);

  const protectedThisMonth = groupSumByCurrency(monthRecovered);
  const atRisk = groupSumByCurrency(
    activeFailed.map((r) => ({ currency: r.currency, cents: r.amountCents })),
  );
  const highRiskMrr = groupSumByCurrency(
    highRiskCustomers.flatMap((c) =>
      c.mrrContributionCents ? [{ currency: c.currency, cents: c.mrrContributionCents }] : [],
    ),
  );

  // One batched read, not one per payment.
  const activeStepRows = await listStepsForFailedPayments(
    db,
    accountId,
    activeFailed.map((p) => p.id),
  );
  const stepsByPayment = new Map<string, typeof activeStepRows>();
  for (const s of activeStepRows) {
    const list = stepsByPayment.get(s.failedPaymentId) ?? [];
    list.push(s);
    stepsByPayment.set(s.failedPaymentId, list);
  }
  const exhausted = activeFailed.filter((p) => isSequenceExhausted(stepsByPayment.get(p.id) ?? []));

  const attention: AttentionRow[] = [];

  for (const d of dueSoonDisputes) {
    if (!d.evidenceDeadline) continue;
    const label = subjectLabel(d.customerName, d.customerEmail);
    attention.push(
      attentionRow({
        key: `dispute-${d.id}`,
        tone: "urgent",
        subject: label,
        detail: "dispute due",
        emphasis: deadlinePhrase(d.evidenceDeadline, nowMs),
        href: `/disputes/${d.id}`,
        ariaLabel: `Open dispute for ${label}`,
        product: "Disputes",
      }),
    );
  }

  const exhaustedShown = exhausted.slice(0, ATTENTION_ROWS_PER_CATEGORY);
  for (const p of exhaustedShown) {
    const label = subjectLabel(p.customerName, p.customerEmail);
    attention.push(
      attentionRow({
        key: `exhausted-${p.id}`,
        tone: "warning",
        subject: label,
        detail: "recovery sequence ended",
        href: `/recovery/payments/${p.id}`,
        ariaLabel: `Open recovery payment for ${label}`,
        product: "Recovery",
      }),
    );
  }
  const exhaustedExtra = exhausted.length - exhaustedShown.length;
  if (exhaustedExtra > 0) {
    attention.push(
      attentionRow({
        key: "exhausted-more",
        tone: "warning",
        subject: `and ${exhaustedExtra} more`,
        detail: exhaustedExtra === 1 ? "recovery sequence ended" : "recovery sequences ended",
        href: "/recovery/payments?status=active",
        ariaLabel: `View ${exhaustedExtra} more ended recovery sequences`,
        product: "Recovery",
      }),
    );
  }

  for (const c of personalOutreach) {
    const label = subjectLabel(c.customerName, c.customerEmail);
    attention.push(
      attentionRow({
        key: `outreach-${c.stripeCustomerId}`,
        tone: "warning",
        subject: label,
        detail: "reach out personally",
        mrrCents: c.mrrContributionCents ?? null,
        mrrCurrency: c.currency,
        href: `/intelligence/customers/${c.stripeCustomerId}`,
        ariaLabel: `Open customer ${label} for outreach`,
        product: "Recovery + Intelligence",
      }),
    );
  }

  const expiringSoon = expiringCards
    .map((c) => ({ ...c, expiresAt: cardExpiryDate(c.expiresMonth, c.expiresYear) }))
    .filter((c) => isCardInAttentionWindow(c.expiresAt, nowMs))
    .slice(0, ATTENTION_ROWS_PER_CATEGORY);
  for (const c of expiringSoon) {
    const label = subjectLabel(c.customerName, c.customerEmail);
    attention.push(
      attentionRow({
        key: `card-${c.id}`,
        tone: "subtle",
        subject: label,
        detail: "card",
        emphasis: expiryPhrase(c.expiresAt, nowMs),
        href: c.stripeCustomerId ? `/intelligence/customers/${c.stripeCustomerId}` : null,
        ariaLabel: `View expiring card customer ${label}`,
        product: "Recovery",
      }),
    );
  }

  const audit = lastAudit[0] ?? null;

  // The conditions the daily sync applies before writing a snapshot.
  const account = accountRow[0] ?? null;
  const mrrSync: MrrSyncState = account?.cancelledAt
    ? "cancelled"
    : account?.processingPaused
      ? "paused"
      : connection === null
        ? "unconnected"
        : "eligible";

  const recoveryRatePct = await recoveryRate;

  return {
    currency: accountCurrencyOf(account?.currency),
    hero: {
      protectedThisMonth,
      recoveredAllTimeCount,
      atRisk,
      activeSequenceCount: activeFailed.length,
      openDisputeCount,
      recoveryRatePct,
    },
    tiles: {
      stripeConnected: connection !== null,
      recoveredThisMonth: protectedThisMonth,
      recoveryRatePct,
      openDisputeCount,
      // Counted on its own: the rows stop at DISPUTE_ATTENTION_LIMIT.
      disputesDueSoonCount: dueSoonCount,
      highRiskMrr,
      highRiskCustomerCount: highRiskCustomers.length,
      lastAuditAt: audit?.runAt ?? null,
      auditLeaking: audit ? auditLeaking(audit) : [],
    },
    attention,
    mrrSync,
  };
}
