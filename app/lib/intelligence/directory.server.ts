import { likeContains } from "@dustinedwards/site-runtime/d1";
import type Stripe from "stripe";
import { and, asc, desc, eq, gte, inArray, isNull, lt, max, or, sql } from "drizzle-orm";
import {
  accounts,
  customerContext,
  disputes,
  engagementEvents,
  failedPayments,
  recoveredPayments,
  type Db,
} from "~/db";
import { accountCurrencyOf } from "~/lib/money/totals";
import { ACTIVE_SUBSCRIPTION_STATUSES } from "./sync-narrow.server";
import {
  accountEngagementEvents,
  customerCurrency,
  inAccountCurrency,
} from "./recommendations.server";
import { FAILED_PAYMENT_STATUS_ACTIVE, HEALTH_SCORE_AT_RISK_THRESHOLD } from "~/lib/constants";
import { WATCH_CEILING, type HealthScoreBand } from "./health-band";

// Every scored customer; all filtering and sorting is in SQL.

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

/** What an MRR sum is in, over the customers inAccountCurrency keeps: the account's (the sync sets it), then USD. */
export async function accountMoneyCurrency(db: Db, accountId: string): Promise<string> {
  const [row] = await db
    .select({ currency: accounts.currency })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  return accountCurrencyOf(row?.currency);
}

/**
 * The currency MRR is counted in, recorded on the account. Read from the newest subscriptions and not the Stripe account's
 * default_currency, which the app's tokens cannot read (connected_account_read, not in stripe-app.json) and which a
 * merchant need not sell in. The recorded one stands while any of them uses it, so a near-even mix does not flip nightly.
 */
export async function resolveAccountCurrency(
  db: Db,
  stripe: Stripe,
  accountId: string,
): Promise<string> {
  const [[account], newest] = await Promise.all([
    db.select({ currency: accounts.currency }).from(accounts).where(eq(accounts.id, accountId)),
    stripe.subscriptions.list({ limit: 100 }),
  ]);
  const uses = new Map<string, number>();
  for (const sub of newest.data) {
    if (ACTIVE_SUBSCRIPTION_STATUSES.has(sub.status))
      uses.set(sub.currency, (uses.get(sub.currency) ?? 0) + 1);
  }
  const stored = account?.currency?.toLowerCase();
  if (uses.size === 0 || (stored && uses.has(stored))) return accountCurrencyOf(stored);
  const [[currency]] = [...uses].sort(([, a], [, b]) => b - a);
  await db
    .update(accounts)
    .set({ currency })
    .where(and(eq(accounts.id, accountId), isNull(accounts.deletedAt)));
  return currency;
}

export interface CustomerDirectoryResult {
  customers: CustomerDirectoryRow[];
  totalCount: number;
  totalMrrCents: number;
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

/** "health_asc" puts unscored (null) customers last. */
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
        mrrCents: sql<number>`coalesce(sum(case when ${inAccountCurrency} then ${customerContext.mrrContributionCents} end), 0)`,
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

/** current_plan_tier is free text, not an enum. */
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

/** The same events as the customer page's Last seen. Not customer_context.last_seen_at, which the nightly sync
 *  sets to its own run time. A customer with no event is left out. */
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
    accountEngagementEvents(
      db
        .select({ id: failedPayments.stripeCustomerId, at: max(engagementEvents.occurredAt) })
        .from(engagementEvents)
        .$dynamic(),
      accountId,
      inArray(failedPayments.stripeCustomerId, stripeCustomerIds),
    ).groupBy(failedPayments.stripeCustomerId),
  ]);
  for (const { id, at } of groups.flat()) {
    if (!id || !at) continue;
    const seen = out.get(id);
    if (!seen || at > seen) out.set(id, at);
  }
  return out;
}

/** Read live from failed_payments, as the customer page does: the sync writes no in-progress signal. */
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
