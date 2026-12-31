import type Stripe from "stripe";
import type { BatchItem } from "drizzle-orm/batch";
import { and, desc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";

import { accounts, customerContext, getDb, mrrSnapshots } from "~/db";
import {
  DAY_MS,
  INTELLIGENCE_MAX_CHARGES_PER_CUSTOMER,
  INTELLIGENCE_MAX_CUSTOMERS_SCANNED,
  INTELLIGENCE_MAX_INVOICES_PER_CUSTOMER,
  INTELLIGENCE_SYNC_BUDGET_MS,
} from "~/lib/constants";
import { monthKey } from "@dustinedwards/site-runtime/time";
import { canReachConnection, reachConnection } from "~/lib/stripe/connection-client";
import { disconnectConnectionLocal } from "~/lib/admin/merchant-cancel.server";
import { accountProcessingEligibleCondition } from "~/lib/cron/due-steps";
import { findActiveConnection } from "~/lib/stripe/connections.server";
import { asId } from "~/lib/stripe/ids";
import { collectPaginated } from "~/lib/stripe/reads";
import {
  billingInterval,
  buildCustomerContextFields,
  monthlyEquivalentCents,
  type ActiveSubscriptionSnapshot,
  type InvoicePaymentObservation,
  type RawBillingLineObservation,
} from "./signals";
import {
  addToSameDay,
  buildMrrSnapshotFields,
  type ChurnReason,
  type CustomerMrrPoint,
} from "./mrr";
import {
  discountedItemCents,
  earliestScheduledChange,
  nextScheduledChange,
  tieredCents,
  type ItemTerms,
  type ScheduledChange,
} from "./subscription-terms";
import { chunked } from "@dustinedwards/site-runtime/d1";
import { errorMessage } from "@dustinedwards/site-runtime/log";
import { stripeMs } from "~/lib/stripe/time";
import { cached, resolveDiscounts, type StripeObjectCaches } from "./sync-stripe-cache.server";
import { resolveAccountCurrency } from "./directory.server";
import { ACTIVE_SUBSCRIPTION_STATUSES, narrowSubscriptionForSync } from "./sync-narrow.server";
import {
  accountDeleted,
  buildCustomerContextUpsert,
  buildDeletedCustomerContextDelete,
  fetchFoxhoundHistoryByCustomer,
} from "./sync-writes.server";

// The live Stripe and D1 seam: one enumeration per account per run feeds customer_context and mrr_snapshots, so
// Stripe is read once. These writes are operational, not money, so no money Durable Object.

interface CustomerStripeSnapshot {
  activeSubscriptions: ActiveSubscriptionSnapshot[];
  billingHistory: RawBillingLineObservation[];
  invoiceHistory: InvoicePaymentObservation[];
  refundCount: number;
  disputeCount: number;
  churnReason: ChurnReason;
  /** What every live subscription bills in, null with none: a customer "can't have two active subscriptions in different
   *  currencies" (docs.stripe.com/billing/customer). */
  currency: string | null;
  /** The earliest planned change or cancellation across the customer's live subscriptions; null when none. */
  scheduledChange: ScheduledChange | null;
}

/** Bounded per customer (INTELLIGENCE_MAX_INVOICES/CHARGES_PER_CUSTOMER). */
async function fetchCustomerStripeSnapshot(
  stripe: Stripe,
  stripeCustomerId: string,
  caches: StripeObjectCaches,
  nowMs: number,
): Promise<CustomerStripeSnapshot> {
  const activeSubscriptions: ActiveSubscriptionSnapshot[] = [];
  // Simultaneous lines are pushed on purpose; buildCustomerContextFields collapses them.
  const billingHistory: RawBillingLineObservation[] = [];
  let churnReason: ChurnReason = null;
  let currency: string | null = null;
  const scheduled: (ScheduledChange | null)[] = [];

  // Discounts and the schedule are expanded so MRR is after coupons, within Stripe's four-level limit.
  const subscriptions = await collectPaginated(
    stripe.subscriptions.list({
      customer: stripeCustomerId,
      status: "all",
      limit: 100,
      expand: ["data.discounts", "data.items.data.discounts", "data.schedule"],
    }),
    narrowSubscriptionForSync,
  );

  for (const sub of subscriptions) {
    const active = ACTIVE_SUBSCRIPTION_STATUSES.has(sub.status);
    const subDiscounts = await resolveDiscounts(
      stripe,
      caches.coupons,
      sub.discounts,
      sub.currency,
    );
    const itemTerms: ItemTerms[] = [];
    for (const item of sub.items) {
      let { unitAmountCents } = item;
      if (unitAmountCents === null && active && item.quantity > 0) {
        const price = await cached(caches.tieredPrices, item.priceId, () =>
          stripe.prices.retrieve(item.priceId, { expand: ["tiers"] }),
        );
        // Failing the account's run keeps yesterday's figures; counting the price as nothing would chart a drop.
        if (!price) throw new Error(`tiered price ${item.priceId} could not be read`);
        unitAmountCents = tieredCents(price, item.quantity) / item.quantity;
      }
      itemTerms.push({
        productId: item.productId,
        unitAmountCents: unitAmountCents ?? 0,
        quantity: item.quantity,
        discounts: await resolveDiscounts(stripe, caches.coupons, item.discounts, sub.currency),
      });
    }
    const periodCents = discountedItemCents(itemTerms, subDiscounts, nowMs);

    const names = await Promise.all(
      sub.items.map(async ({ productId }) => {
        if (!active || !productId) return null;
        const product = await cached(caches.products, productId, () =>
          stripe.products.retrieve(productId),
        );
        return product?.name ?? null;
      }),
    );
    sub.items.forEach((item, i) => {
      // One unit's cost per period after discounts.
      const unitAmountCents = item.quantity > 0 ? periodCents[i] / item.quantity : 0;
      if (active) {
        activeSubscriptions.push({
          priceId: item.priceId,
          productName: names[i],
          quantity: item.quantity,
          interval: item.interval,
          intervalCount: item.intervalCount,
          unitAmountCents,
        });
      }
      billingHistory.push({
        at: sub.createdMs,
        priceId: item.priceId,
        quantity: item.quantity,
        interval: item.interval,
        // Ranking only (collapseBillingObservations).
        valueCents: monthlyEquivalentCents(
          unitAmountCents,
          item.quantity,
          item.interval,
          item.intervalCount,
        ),
      });
    });
    if (sub.churnReason) churnReason = sub.churnReason;
    if (active) {
      currency = sub.currency;
      if (sub.schedule) scheduled.push(nextScheduledChange(sub.schedule, nowMs));
      if (sub.cancelAtMs !== null && sub.cancelAtMs > nowMs)
        scheduled.push({ kind: "cancel", atMs: sub.cancelAtMs });
    }
  }

  const invoiceHistory: InvoicePaymentObservation[] = [];
  let invoicesScanned = 0;
  for await (const invoice of stripe.invoices.list({
    customer: stripeCustomerId,
    limit: 100,
  })) {
    invoicesScanned += 1;
    if (invoicesScanned > INTELLIGENCE_MAX_INVOICES_PER_CUSTOMER) break;
    invoiceHistory.push({
      dueAt: stripeMs(invoice.due_date),
      paidAt: stripeMs(invoice.status_transitions?.paid_at),
    });
    for (const line of invoice.lines.data) {
      const priceDetails = line.pricing?.price_details;
      if (!priceDetails) continue;
      const priceId = asId(priceDetails.price);
      if (!priceId) continue;
      const price = await cached(caches.prices, priceId, () => stripe.prices.retrieve(priceId));
      billingHistory.push({
        at: stripeMs(invoice.created),
        priceId,
        quantity: line.quantity ?? 1,
        interval: billingInterval(price?.recurring?.interval),
        // Signed (negative for a proration credit), so an upgrade's charge outranks its credit.
        valueCents: line.amount,
      });
    }
  }

  let refundCount = 0;
  let disputeCount = 0;
  let chargesScanned = 0;
  for await (const charge of stripe.charges.list({
    customer: stripeCustomerId,
    limit: 100,
  })) {
    chargesScanned += 1;
    if (chargesScanned > INTELLIGENCE_MAX_CHARGES_PER_CUSTOMER) break;
    if (charge.refunded) refundCount += 1;
    if (charge.disputed) disputeCount += 1;
  }

  return {
    activeSubscriptions,
    billingHistory,
    invoiceHistory,
    refundCount,
    disputeCount,
    churnReason,
    currency,
    scheduledChange: earliestScheduledChange(scheduled),
  };
}

const UPSERTS_PER_BATCH = 100;

export interface AccountSyncResult {
  accountId: string;
  customersProcessed: number;
  snapshotWritten: boolean;
  /** Hit INTELLIGENCE_MAX_CUSTOMERS_SCANNED or its share of the time. There is no resumption cursor and Stripe lists
   *  newest-first, so a truncated account rescans the same customers every run; this makes that visible in
   *  cron_run_log, and isMrrIncomplete (trends.server.ts) to the merchant. */
  truncated: boolean;
  /** The cron handler fails the run on any. */
  error: string | null;
}

/** The result of a run that synced no customer. */
function noSyncResult(
  accountId: string,
  fields: Partial<Pick<AccountSyncResult, "truncated" | "error">> = {},
): AccountSyncResult {
  return {
    accountId,
    customersProcessed: 0,
    snapshotWritten: false,
    truncated: false,
    error: null,
    ...fields,
  };
}

/** A no-op, not an error, when the account has no active Stripe connection. */
async function runIntelligenceSyncForAccount(
  env: Env,
  accountId: string,
  nowMs: number,
  /** Clock time the scan stops at. */
  deadlineMs: number,
): Promise<AccountSyncResult> {
  const db = getDb(env);
  const connection = await findActiveConnection(db, accountId);
  if (!canReachConnection(connection)) {
    return noSyncResult(accountId);
  }

  const stripe = await reachConnection(env, connection);
  const currency = await resolveAccountCurrency(db, stripe, accountId);

  const [priorSnapshotRows, priorContextRows, history] = await Promise.all([
    db
      .select()
      .from(mrrSnapshots)
      .where(eq(mrrSnapshots.accountId, accountId))
      .orderBy(desc(mrrSnapshots.snapshotDate))
      .limit(1),
    db
      .select({
        stripeCustomerId: customerContext.stripeCustomerId,
        mrrContributionCents: customerContext.mrrContributionCents,
        currency: customerContext.currency,
      })
      .from(customerContext)
      .where(eq(customerContext.accountId, accountId)),
    fetchFoxhoundHistoryByCustomer(db, accountId),
  ]);
  // One in another currency is not comparable: this run starts the account again.
  const priorSnapshot = priorSnapshotRows.find((s) => s.currency === currency);
  const hasPriorSnapshot = priorSnapshot !== undefined;
  const priorByCustomer = hasPriorSnapshot
    ? new Map(
        priorContextRows
          .filter((r) => (r.currency ?? currency) === currency)
          .map((r) => [r.stripeCustomerId, r.mrrContributionCents ?? 0]),
      )
    : null;

  const now = new Date(nowMs);
  const currentPoints: CustomerMrrPoint[] = [];
  // Written in batches, so thousands of customers are not one D1 call.
  const upserts: BatchItem<"sqlite">[] = [];
  const caches: StripeObjectCaches = {
    coupons: new Map(),
    products: new Map(),
    prices: new Map(),
    tieredPrices: new Map(),
  };
  let scanned = 0;
  let truncated = false;

  for await (const customer of stripe.customers.list({ limit: 100 })) {
    scanned += 1;
    if (scanned > INTELLIGENCE_MAX_CUSTOMERS_SCANNED || Date.now() > deadlineMs) {
      truncated = true;
      break;
    }
    if (customer.deleted) continue;

    const snapshot = await fetchCustomerStripeSnapshot(stripe, customer.id, caches, nowMs);
    const customerSinceMs = stripeMs(customer.created);
    const fields = buildCustomerContextFields({
      customerSinceMs,
      nowMs,
      activeSubscriptions: snapshot.activeSubscriptions,
      billingHistory: snapshot.billingHistory,
      invoiceHistory: snapshot.invoiceHistory,
      refundCount: snapshot.refundCount,
      disputeCount: snapshot.disputeCount,
      recoveryRows: history.recovery.get(customer.id) ?? [],
      disputeRows: history.dispute.get(customer.id) ?? [],
      engagementRows: history.engagement.get(customer.id) ?? [],
    });

    if ((snapshot.currency ?? currency) === currency) {
      currentPoints.push({
        stripeCustomerId: customer.id,
        mrrCents: fields.mrrContributionCents,
        planName: fields.currentPlanName,
        cohortKey: monthKey(new Date(customerSinceMs)),
        churnReason: snapshot.churnReason,
      });
    } else {
      // Left out of MRR, not churned from it.
      priorByCustomer?.delete(customer.id);
    }

    upserts.push(
      buildCustomerContextUpsert(db, {
        accountId,
        stripeCustomerId: customer.id,
        customerEmail: customer.email ?? null,
        customerName: customer.name ?? null,
        customerSince: new Date(customerSinceMs),
        now,
        fields,
        currency: snapshot.currency,
        scheduledChange: snapshot.scheduledChange,
      }),
    );
  }

  const deletedSince = buildDeletedCustomerContextDelete(db, accountId);
  for (const slice of chunked(upserts, UPSERTS_PER_BATCH)) {
    await db.batch([slice[0], ...slice.slice(1), deletedSince]);
  }

  // Nothing to snapshot: no customers and no prior snapshot would just record an all-zero row.
  if (currentPoints.length === 0 && !hasPriorSnapshot) {
    return noSyncResult(accountId, { truncated });
  }
  // A truncated scan's MRR row would chart a drop that never happened; the charts keep the last complete day.
  if (truncated) {
    return {
      accountId,
      customersProcessed: upserts.length,
      snapshotWritten: false,
      truncated,
      error: null,
    };
  }

  const today = Math.floor(nowMs / DAY_MS);
  const fresh = { snapshotDate: now, ...buildMrrSnapshotFields(priorByCustomer, currentPoints) };
  const snapshotFields =
    priorSnapshot && Math.floor(priorSnapshot.snapshotDate.getTime() / DAY_MS) === today
      ? addToSameDay(priorSnapshot, fresh)
      : fresh;
  // One row per account per UTC day (mrr_snapshots_account_day_uq): a same-day re-sync replaces it, its movements added.
  const replaceDay = db
    .delete(mrrSnapshots)
    .where(
      and(
        eq(mrrSnapshots.accountId, accountId),
        sql`${mrrSnapshots.snapshotDate} / ${sql.raw(String(DAY_MS))} = ${today}`,
      ),
    );
  const insertDay = db.insert(mrrSnapshots).values({
    accountId,
    snapshotDate: snapshotFields.snapshotDate,
    currency,
    totalMrrCents: snapshotFields.totalMrrCents,
    newMrrCents: snapshotFields.newMrrCents,
    expansionMrrCents: snapshotFields.expansionMrrCents,
    contractionMrrCents: snapshotFields.contractionMrrCents,
    churnMrrCents: snapshotFields.churnMrrCents,
    reactivationMrrCents: snapshotFields.reactivationMrrCents,
    activeCustomersCount: snapshotFields.activeCustomersCount,
    newCustomersCount: snapshotFields.newCustomersCount,
    churnedCustomersCount: snapshotFields.churnedCustomersCount,
    perPlanBreakdown: snapshotFields.perPlanBreakdown,
    perCohortBreakdown: snapshotFields.perCohortBreakdown,
    perChannelBreakdown: snapshotFields.perChannelBreakdown,
    voluntaryChurnRateBps: snapshotFields.voluntaryChurnRateBps,
    involuntaryChurnRateBps: snapshotFields.involuntaryChurnRateBps,
    netRevenueRetentionBps: snapshotFields.netRevenueRetentionBps,
    grossRevenueRetentionBps: snapshotFields.grossRevenueRetentionBps,
    createdAt: now,
  });
  // Every customer was read, so one with MRR this run did not write is gone from Stripe: churned above, and only once.
  const zeroVanished = db
    .update(customerContext)
    .set({
      mrrContributionCents: 0,
      activeSubscriptionsCount: 0,
      scheduledChangeKind: null,
      scheduledChangeAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(customerContext.accountId, accountId),
        gt(customerContext.mrrContributionCents, 0),
        or(isNull(customerContext.lastSeenAt), lt(customerContext.lastSeenAt, now)),
      ),
    );
  const estimate = db
    .update(accounts)
    .set({ mrrEstimateCents: snapshotFields.totalMrrCents })
    .where(and(eq(accounts.id, accountId), isNull(accounts.deletedAt)));
  // The account can be deleted while Stripe is read: the deletion's scrub is not undone.
  const dropIfDeleted = db
    .delete(mrrSnapshots)
    .where(and(eq(mrrSnapshots.accountId, accountId), accountDeleted(db, accountId)));
  await db.batch([replaceDay, insertDay, zeroVanished, estimate, dropIfDeleted]);

  return {
    accountId,
    customersProcessed: upserts.length,
    snapshotWritten: true,
    truncated,
    error: null,
  };
}

export async function runIntelligenceSyncForAllAccounts(
  env: Env,
  nowMs: number,
): Promise<AccountSyncResult[]> {
  const db = getDb(env);
  const eligible = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(accountProcessingEligibleCondition());

  const results: AccountSyncResult[] = [];
  const endMs = Date.now() + INTELLIGENCE_SYNC_BUDGET_MS;
  for (const [i, { id }] of eligible.entries()) {
    // An equal share of what is left, so one large account does not take the time of those after it.
    const deadlineMs = Date.now() + (endMs - Date.now()) / (eligible.length - i);
    try {
      results.push(await runIntelligenceSyncForAccount(env, id, nowMs, deadlineMs));
    } catch (err) {
      // Stripe answers account_invalid when the account is deleted or its grant revoked
      // (docs.stripe.com/error-codes): disconnect and skip it.
      const revoked = (err as { code?: string }).code === "account_invalid";
      const connection = revoked ? await findActiveConnection(db, id) : null;
      if (connection && (await disconnectConnectionLocal(db, id, connection.id, new Date(nowMs)))) {
        results.push(noSyncResult(id));
        continue;
      }
      results.push(noSyncResult(id, { error: errorMessage(err) }));
      console.error(`intelligence sync failed for account ${id}:`, errorMessage(err));
    }
  }
  return results;
}
