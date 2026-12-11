import { and, asc, count, desc, eq, gte, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { SQLiteSelect } from "drizzle-orm/sqlite-core";
import { inList, likeStartsWith } from "@dustinedwards/site-runtime/d1";

import {
  accounts,
  customerContext,
  engagementEvents,
  failedPayments,
  recoverySteps,
  type Db,
} from "~/db";
import { countRows } from "~/db/scope";
import { DAY_MS } from "~/lib/constants";

import {
  ACTIONABLE_RECOMMENDATIONS,
  recommendCustomer,
  type CustomerRecommendation,
  type RecommendedAction,
} from "./recommend";

// The three recommendation inputs, read from Foxhound's own tables, and the list /intelligence/recommendations shows.
// Engagement: recovery emails sent and tracked opens in the last 30 days, and the last open (engagement_events,
// first-party tracking, which already drops bots, prefetch and HEAD; clicks are ignored). Recovery history is
// customer_context's recovery_signals. Value is the customer's MRR against every customer. One query per input
// for the whole account, grouped in memory.

export const ENGAGEMENT_WINDOW_DAYS = 30;

/** A customer's currency, in any customer_context query. The sync leaves customer_context.currency null and reports MRR in the account's currency (signals.ts), so every view falls back to the account's, then USD. */
export const customerCurrency = sql<string>`coalesce(${customerContext.currency}, (select ${accounts.currency} from ${accounts} where ${accounts.id} = ${customerContext.accountId}), 'usd')`;

/** Narrows a select from engagement_events to one account's events, joined through their step to the failed payment (and so its customer), that also meet `condition`. The account is checked on both the event and the payment. */
export function accountEngagementEvents<T extends SQLiteSelect>(
  query: T,
  accountId: string,
  condition: SQL | undefined,
) {
  return query
    .innerJoin(recoverySteps, eq(recoverySteps.id, engagementEvents.recoveryStepId))
    .innerJoin(failedPayments, eq(failedPayments.id, recoverySteps.failedPaymentId))
    .where(
      and(
        eq(engagementEvents.accountId, accountId),
        eq(failedPayments.accountId, accountId),
        condition,
      ),
    );
}

export interface RecommendationSubject {
  stripeCustomerId: string;
  mrrContributionCents: number;
  recoverySignals: unknown;
}

interface EngagementTally {
  sent30d: number;
  opened30d: number;
  lastOpenAtMs: number | null;
}

async function loadEngagementTallies(
  db: Db,
  accountId: string,
  nowMs: number,
  onlyCustomerId?: string,
): Promise<Map<string, EngagementTally>> {
  const cutoff = new Date(nowMs - ENGAGEMENT_WINDOW_DAYS * DAY_MS);
  const customer = onlyCustomerId ? eq(failedPayments.stripeCustomerId, onlyCustomerId) : undefined;
  const [sends, opens] = await Promise.all([
    db
      .select({ stripeCustomerId: failedPayments.stripeCustomerId, sent: count() })
      .from(recoverySteps)
      .innerJoin(failedPayments, eq(failedPayments.id, recoverySteps.failedPaymentId))
      .where(
        and(
          eq(recoverySteps.accountId, accountId),
          eq(failedPayments.accountId, accountId),
          isNull(recoverySteps.deletedAt),
          isNull(failedPayments.deletedAt),
          likeStartsWith(recoverySteps.result, "email_sent"),
          gte(recoverySteps.executedAt, cutoff),
          customer,
        ),
      )
      .groupBy(failedPayments.stripeCustomerId),
    accountEngagementEvents(
      db
        .select({
          stripeCustomerId: failedPayments.stripeCustomerId,
          occurredAt: engagementEvents.occurredAt,
        })
        .from(engagementEvents)
        .$dynamic(),
      accountId,
      and(eq(engagementEvents.eventType, "open"), customer),
    ),
  ]);

  const tallies = new Map<string, EngagementTally>();
  const tally = (id: string) => {
    let t = tallies.get(id);
    if (!t) {
      t = { sent30d: 0, opened30d: 0, lastOpenAtMs: null };
      tallies.set(id, t);
    }
    return t;
  };
  for (const s of sends) tally(s.stripeCustomerId).sent30d = s.sent;
  for (const o of opens) {
    const t = tally(o.stripeCustomerId);
    const at = o.occurredAt.getTime();
    if (at >= cutoff.getTime()) t.opened30d += 1;
    if (t.lastOpenAtMs === null || at > t.lastOpenAtMs) t.lastOpenAtMs = at;
  }
  return tallies;
}

function signalCount(signals: unknown, key: "failedPaymentCount" | "recoveredCount"): number {
  if (!signals || typeof signals !== "object") return 0;
  const v = (signals as Record<string, unknown>)[key];
  return typeof v === "number" ? v : 0;
}

const NO_ENGAGEMENT: EngagementTally = { sent30d: 0, opened30d: 0, lastOpenAtMs: null };

/** One customer's rules, from the account's engagement tallies and every customer's MRR, ascending. */
function recommendFromTallies(
  tallies: Map<string, EngagementTally>,
  subject: RecommendationSubject,
  accountMrrAscending: number[],
  nowMs: number,
): CustomerRecommendation {
  return recommendCustomer({
    engagement: { ...(tallies.get(subject.stripeCustomerId) ?? NO_ENGAGEMENT), nowMs },
    failedPaymentCount: signalCount(subject.recoverySignals, "failedPaymentCount"),
    recoveredCount: signalCount(subject.recoverySignals, "recoveredCount"),
    mrrContributionCents: subject.mrrContributionCents,
    accountMrrAscending,
  });
}

/** The rules for every given customer of one account. `subjects` must be every customer on the account, because
 *  the value band is a percentile across all of them. */
export async function recommendForAccount(
  db: Db,
  accountId: string,
  subjects: readonly RecommendationSubject[],
  nowMs: number,
): Promise<Map<string, CustomerRecommendation>> {
  const tallies = await loadEngagementTallies(db, accountId, nowMs);
  const accountMrrAscending = subjects.map((s) => s.mrrContributionCents).sort((a, b) => a - b);
  const out = new Map<string, CustomerRecommendation>();
  for (const s of subjects) {
    out.set(s.stripeCustomerId, recommendFromTallies(tallies, s, accountMrrAscending, nowMs));
  }
  return out;
}

/** One customer's recommendation, worked out when a page asks. Null when the customer has no customer_context
 *  row (no Stripe customer, or not synced yet). Read-only. */
export async function recommendOneCustomer(
  db: Db,
  accountId: string,
  stripeCustomerId: string | null,
  nowMs: number,
): Promise<{ result: CustomerRecommendation; currency: string } | null> {
  if (!stripeCustomerId) return null;
  const [subject] = await db
    .select({
      mrrContributionCents: customerContext.mrrContributionCents,
      recoverySignals: customerContext.recoverySignals,
      currency: customerCurrency,
    })
    .from(customerContext)
    .where(
      and(
        eq(customerContext.accountId, accountId),
        eq(customerContext.stripeCustomerId, stripeCustomerId),
      ),
    )
    .limit(1);
  if (!subject) return null;
  const [everyMrr, tallies] = await Promise.all([
    db
      .select({ mrr: customerContext.mrrContributionCents })
      .from(customerContext)
      .where(eq(customerContext.accountId, accountId)),
    loadEngagementTallies(db, accountId, nowMs, stripeCustomerId),
  ]);
  const result = recommendFromTallies(
    tallies,
    {
      stripeCustomerId,
      mrrContributionCents: subject.mrrContributionCents ?? 0,
      recoverySignals: subject.recoverySignals,
    },
    everyMrr.map((r) => r.mrr ?? 0).sort((a, b) => a - b),
    nowMs,
  );
  return { result, currency: subject.currency };
}

/** The customers among `stripeCustomerIds` whose stored action is personal outreach. */
export async function personalOutreachCustomerIds(
  db: Db,
  accountId: string,
  stripeCustomerIds: readonly string[],
): Promise<string[]> {
  const ids = [...new Set(stripeCustomerIds.filter(Boolean))];
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: customerContext.stripeCustomerId })
    .from(customerContext)
    .where(
      and(
        eq(customerContext.accountId, accountId),
        eq(customerContext.recommendedAction, "personal_outreach"),
        inList(customerContext.stripeCustomerId, ids),
      ),
    );
  return rows.map((r) => r.id);
}

export const RECOMMENDATIONS_PAGE_SIZE = 50;

export interface RecommendationRow {
  stripeCustomerId: string;
  customerName: string | null;
  planName: string | null;
  mrrContributionCents: number;
  currency: string;
  healthScore: number | null;
  recommendedAction: RecommendedAction;
}

/** The account's customers whose action asks for attention, highest MRR first, a page of 50, with the total. */
export async function listActionableRecommendations(
  db: Db,
  accountId: string,
  page: number,
): Promise<{ rows: RecommendationRow[]; totalCount: number }> {
  const where = and(
    eq(customerContext.accountId, accountId),
    inArray(customerContext.recommendedAction, [...ACTIONABLE_RECOMMENDATIONS]),
  );
  const [totalCount, rows] = await Promise.all([
    countRows(db, customerContext, where),
    db
      .select({
        stripeCustomerId: customerContext.stripeCustomerId,
        customerName: customerContext.customerName,
        planName: customerContext.currentPlanName,
        mrrContributionCents: customerContext.mrrContributionCents,
        currency: customerCurrency,
        healthScore: customerContext.healthScore,
        recommendedAction: customerContext.recommendedAction,
      })
      .from(customerContext)
      .where(where)
      .orderBy(
        isNull(customerContext.mrrContributionCents),
        desc(customerContext.mrrContributionCents),
        // Customers on the same plan tie on MRR, and a tie has no stable order under LIMIT/OFFSET.
        asc(customerContext.stripeCustomerId),
      )
      .limit(RECOMMENDATIONS_PAGE_SIZE)
      .offset((page - 1) * RECOMMENDATIONS_PAGE_SIZE),
  ]);
  return {
    totalCount,
    rows: rows.map((r) => ({
      ...r,
      mrrContributionCents: r.mrrContributionCents ?? 0,
      recommendedAction: r.recommendedAction as RecommendedAction,
    })),
  };
}
