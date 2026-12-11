// The Intelligence customer directory: the paged, filtered customer list and the tier options its filter offers.

import { likeContains } from "@dustinedwards/site-runtime/d1";
import { and, asc, desc, eq, gte, inArray, isNull, lt, max, or, sql } from "drizzle-orm";
import {
  accounts,
  customerContext,
  disputes,
  engagementEvents,
  failedPayments,
  recoveredPayments,
  recoverySteps,
  type Db,
} from "~/db";
import { accountCurrencyOf } from "~/lib/money/totals";
import { customerCurrency } from "./recommendations.server";
import { FAILED_PAYMENT_STATUS_ACTIVE, HEALTH_SCORE_AT_RISK_THRESHOLD } from "~/lib/constants";
import { WATCH_CEILING, type HealthScoreBand } from "./health-band";

// Every scored customer, not just the at-risk few. Every filter and the sort live in SQL, never a client-side filter.

export type CustomerDirectorySort = "health_asc" | "mrr_desc";

export interface CustomerDirectoryFilters {
  search: string | null;
  tier: string | null;
  healthBand: HealthScoreBand | null;
  sort: CustomerDirectorySort;
  page: number;
}

interface CustomerDirectoryRow {
  stripeCustomerId: string;
  customerName: string | null;
  customerEmail: string | null;
  currentPlanTier: string | null;
  mrrContributionCents: number;
  currency: string;
  healthScore: number | null;
  lastSeenAt: Date | null;
  recoverySignals: unknown;
  disputeSignals: unknown;
  recommendedAction: string | null;
  scheduledChangeKind: string | null;
  scheduledChangeAt: Date | null;
}

/**
 * The currency a total over customer_context is in. The sync reports every customer's MRR in the account's
 * currency (signals.ts), so a sum across customers is one currency: the account's, then USD. Never a literal.
 */
export async function accountMoneyCurrency(db: Db, accountId: string): Promise<string> {
  const [row] = await db
    .select({ currency: accounts.currency })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  return accountCurrencyOf(row?.currency);
}

export interface CustomerDirectoryResult {
  customers: CustomerDirectoryRow[];
  totalCount: number;
  totalMrrCents: number;
  /** What `totalMrrCents` is in. */
  currency: string;
  page: number;
  totalPages: number;
}

const CUSTOMER_DIRECTORY_PAGE_SIZE = 50;

export function healthBandCondition(band: HealthScoreBand | null) {
  if (band === "healthy") return gte(customerContext.healthScore, WATCH_CEILING);
  if (band === "watch") {
    return and(
      gte(customerContext.healthScore, HEALTH_SCORE_AT_RISK_THRESHOLD),
      lt(customerContext.healthScore, WATCH_CEILING),
    );
  }
  if (band === "at_risk") return lt(customerContext.healthScore, HEALTH_SCORE_AT_RISK_THRESHOLD);
  return undefined;
}

/** Every customer_context row for the account, filtered, sorted and paginated in SQL. Sort "health_asc" (the
 *  default) puts the lowest scores first, with null (not yet scored) always last regardless of direction. */
export async function listCustomerDirectory(
  db: Db,
  accountId: string,
  filters: CustomerDirectoryFilters,
): Promise<CustomerDirectoryResult> {
  const conditions = [eq(customerContext.accountId, accountId)];
  if (filters.search) {
    const term = filters.search;
    const searchCondition = or(
      likeContains(customerContext.customerName, term),
      likeContains(customerContext.customerEmail, term),
    );
    if (searchCondition) conditions.push(searchCondition);
  }
  if (filters.tier) conditions.push(eq(customerContext.currentPlanTier, filters.tier));
  const bandCondition = healthBandCondition(filters.healthBand);
  if (bandCondition) conditions.push(bandCondition);
  const where = and(...conditions);

  const [[totals], currency] = await Promise.all([
    db
      .select({
        count: sql<number>`count(*)`,
        mrrCents: sql<number>`coalesce(sum(${customerContext.mrrContributionCents}), 0)`,
      })
      .from(customerContext)
      .where(where),
    accountMoneyCurrency(db, accountId),
  ]);
  const totalCount = Number(totals?.count ?? 0);

  const totalPages = Math.max(1, Math.ceil(totalCount / CUSTOMER_DIRECTORY_PAGE_SIZE));
  const page = Math.min(Math.max(1, filters.page), totalPages);

  const nullsLast = sql`${customerContext.healthScore} IS NULL`;
  const orderBy =
    filters.sort === "mrr_desc"
      ? [desc(customerContext.mrrContributionCents)]
      : [nullsLast, asc(customerContext.healthScore)];

  const rows = await db
    .select({
      stripeCustomerId: customerContext.stripeCustomerId,
      customerName: customerContext.customerName,
      customerEmail: customerContext.customerEmail,
      currentPlanTier: customerContext.currentPlanTier,
      mrrContributionCents: customerContext.mrrContributionCents,
      currency: customerCurrency,
      healthScore: customerContext.healthScore,
      recoverySignals: customerContext.recoverySignals,
      disputeSignals: customerContext.disputeSignals,
      recommendedAction: customerContext.recommendedAction,
      scheduledChangeKind: customerContext.scheduledChangeKind,
      scheduledChangeAt: customerContext.scheduledChangeAt,
    })
    .from(customerContext)
    .where(where)
    .orderBy(...orderBy)
    .limit(CUSTOMER_DIRECTORY_PAGE_SIZE)
    .offset((page - 1) * CUSTOMER_DIRECTORY_PAGE_SIZE);

  const lastSeen = await customersLastActivity(
    db,
    accountId,
    rows.map((r) => r.stripeCustomerId),
  );
  return {
    customers: rows.map((r) => ({
      ...r,
      mrrContributionCents: r.mrrContributionCents ?? 0,
      lastSeenAt: lastSeen.get(r.stripeCustomerId) ?? null,
    })),
    totalCount,
    totalMrrCents: Number(totals?.mrrCents ?? 0),
    currency,
    page,
    totalPages,
  };
}

/** The distinct plan tiers on this account's customers, for the tier filter (current_plan_tier is free text, not an enum). */
export async function listCustomerTiers(db: Db, accountId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ tier: customerContext.currentPlanTier })
    .from(customerContext)
    .where(eq(customerContext.accountId, accountId));
  return rows
    .map((r) => r.tier)
    .filter((t): t is string => typeof t === "string" && t.length > 0)
    .sort();
}

/** Each customer's latest event on Foxhound's own tables: a failed payment, a recovery, a dispute or an email
 *  open or click, the same events as the customer page's Last seen. Not customer_context.last_seen_at, which the
 *  nightly sync sets to its own run time for every customer. A customer with no event is left out. */
async function customersLastActivity(
  db: Db,
  accountId: string,
  stripeCustomerIds: string[],
): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  if (stripeCustomerIds.length === 0) return out;
  const ofFailed = and(
    eq(failedPayments.accountId, accountId),
    inArray(failedPayments.stripeCustomerId, stripeCustomerIds),
    isNull(failedPayments.deletedAt),
  );
  const groups = await Promise.all([
    db
      .select({ id: failedPayments.stripeCustomerId, at: max(failedPayments.detectedAt) })
      .from(failedPayments)
      .where(ofFailed)
      .groupBy(failedPayments.stripeCustomerId),
    db
      .select({ id: failedPayments.stripeCustomerId, at: max(recoveredPayments.recoveredAt) })
      .from(recoveredPayments)
      .innerJoin(failedPayments, eq(failedPayments.id, recoveredPayments.failedPaymentId))
      .where(
        and(
          ofFailed,
          eq(recoveredPayments.accountId, accountId),
          isNull(recoveredPayments.deletedAt),
        ),
      )
      .groupBy(failedPayments.stripeCustomerId),
    db
      .select({ id: disputes.stripeCustomerId, at: max(disputes.createdAt) })
      .from(disputes)
      .where(
        and(
          eq(disputes.accountId, accountId),
          inArray(disputes.stripeCustomerId, stripeCustomerIds),
        ),
      )
      .groupBy(disputes.stripeCustomerId),
    db
      .select({ id: failedPayments.stripeCustomerId, at: max(engagementEvents.occurredAt) })
      .from(engagementEvents)
      .innerJoin(recoverySteps, eq(recoverySteps.id, engagementEvents.recoveryStepId))
      .innerJoin(failedPayments, eq(failedPayments.id, recoverySteps.failedPaymentId))
      .where(
        and(
          eq(engagementEvents.accountId, accountId),
          eq(failedPayments.accountId, accountId),
          inArray(failedPayments.stripeCustomerId, stripeCustomerIds),
        ),
      )
      .groupBy(failedPayments.stripeCustomerId),
  ]);
  for (const { id, at } of groups.flat()) {
    if (!id || !at) continue;
    const seen = out.get(id);
    if (!seen || at > seen) out.set(id, at);
  }
  return out;
}

/**
 * Which of these customers have a recovery in progress now: an active failed payment. Read live from failed_payments, the same rule the customer page uses, because the customer_context sync writes no in-progress signal.
 */
export async function customersWithActiveRecovery(
  db: Db,
  accountId: string,
  stripeCustomerIds: string[],
): Promise<Set<string>> {
  if (stripeCustomerIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ stripeCustomerId: failedPayments.stripeCustomerId })
    .from(failedPayments)
    .where(
      and(
        eq(failedPayments.accountId, accountId),
        eq(failedPayments.status, FAILED_PAYMENT_STATUS_ACTIVE),
        isNull(failedPayments.deletedAt),
        inArray(failedPayments.stripeCustomerId, stripeCustomerIds),
      ),
    );
  return new Set(rows.map((r) => r.stripeCustomerId));
}
