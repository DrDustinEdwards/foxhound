// Dashboard read models: recent failures and their outcomes, win-back counts, onboarding and connection summaries,
// ROI, deliverability and upcoming steps. Account-scoped and read-only. A windowed query takes a cutoff (null is
// all time), so the same functions serve the range the dashboard follows and its fixed 30 days
// (app/lib/dashboard/recovery-window.server.ts composes them).

import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gte,
  isNull,
  lte,
  notInArray,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import { inList, likeStartsWith } from "@dustinedwards/site-runtime/d1";
import { byAccountActive } from "~/db/scope";
import { stepPendingCondition } from "~/lib/cron/due-steps";
import { NO_EFFECT_RESULTS } from "~/lib/recovery/step-state";
import { activePrimaryConnectionWhere } from "~/lib/stripe/connections.server";
import {
  billableRecoveryRowConditions,
  exemptionDidNotForgiveRecovery,
  standingAttributedRecoveryConditions,
} from "~/db/billable";
import {
  type Db,
  accounts,
  billingLineItems,
  emailSends,
  emailSuppressions,
  failedPayments,
  recoveredPayments,
  recoverySteps,
  stripeConnections,
  winBackSequences,
} from "~/db";
import type { DeclineCategory } from "~/lib/constants";
import { SUPPRESSION_REASON } from "~/lib/email/events";
import { type FailedPaymentRow } from "./queries.server";

const RECENT_FAILED_PAYMENTS_LIMIT = 8;

/** `column` on/after `cutoffMs`; no condition (all time) when null. */
function onOrAfter(column: AnyColumn, cutoffMs: number | null): SQL | undefined {
  return cutoffMs === null ? undefined : gte(column, new Date(cutoffMs));
}

/** The account's live, non-renewal-noise failures detected on/after `cutoffMs` (all time when null). */
function windowedFailures(accountId: string, cutoffMs: number | null) {
  return and(
    byAccountActive(failedPayments.accountId, failedPayments.deletedAt, accountId),
    eq(failedPayments.isRenewalNoise, false),
    onOrAfter(failedPayments.detectedAt, cutoffMs),
  );
}

/** The `limit` most recent of windowedFailures, for the dashboard's recent-activity preview. */
export async function listRecentFailedPayments(
  db: Db,
  accountId: string,
  cutoffMs: number | null,
  limit: number = RECENT_FAILED_PAYMENTS_LIMIT,
): Promise<FailedPaymentRow[]> {
  return db
    .select()
    .from(failedPayments)
    .where(windowedFailures(accountId, cutoffMs))
    .orderBy(desc(failedPayments.detectedAt))
    .limit(limit);
}

export interface FailureOutcomeRow {
  detectedAt: Date;
  declineCategory: DeclineCategory;
  /** Null when this failure has not recovered. */
  recoveredAt: Date | null;
}

/**
 * Every one of windowedFailures, with when it has since recovered. ONE cohort: the counts, per-category
 * stats, recovery timing, breakdown, sparkline and daily trend all derive from these rows, never from
 * two populations anchored on two different timestamps.
 */
export async function listFailuresWithOutcome(
  db: Db,
  accountId: string,
  cutoffMs: number | null,
): Promise<FailureOutcomeRow[]> {
  const rows = await db
    .select({
      detectedAt: failedPayments.detectedAt,
      declineCategory: failedPayments.declineCategory,
      recoveredAt: recoveredPayments.recoveredAt,
    })
    .from(failedPayments)
    .leftJoin(recoveredPayments, eq(recoveredPayments.failedPaymentId, failedPayments.id))
    .where(windowedFailures(accountId, cutoffMs));
  return rows.map((r) => ({ ...r, declineCategory: r.declineCategory as DeclineCategory }));
}

/**
 * Recovered payments on/after `cutoffMs` (all time when null), renewal noise excluded, with their failure's
 * detection time and category. A cash-flow population anchored on WHEN THE MONEY CAME BACK: recovered
 * revenue, the revenue-trend bars and the recovery-rate chart's recovered counts.
 */
export async function listRecoveredWithFailureContext(
  db: Db,
  accountId: string,
  cutoffMs: number | null,
): Promise<
  {
    recoveredAt: Date;
    amountCents: number;
    currency: string;
    detectedAt: Date;
    declineCategory: DeclineCategory;
  }[]
> {
  const rows = await db
    .select({
      recoveredAt: recoveredPayments.recoveredAt,
      amountCents: recoveredPayments.amountCents,
      currency: recoveredPayments.currency,
      detectedAt: failedPayments.detectedAt,
      declineCategory: failedPayments.declineCategory,
    })
    .from(recoveredPayments)
    .innerJoin(failedPayments, eq(failedPayments.id, recoveredPayments.failedPaymentId))
    .where(
      and(
        eq(recoveredPayments.accountId, accountId),
        eq(failedPayments.isRenewalNoise, false),
        onOrAfter(recoveredPayments.recoveredAt, cutoffMs),
      ),
    );
  return rows.map((r) => ({ ...r, declineCategory: r.declineCategory as DeclineCategory }));
}

/**
 * TOTAL failed payments per customer id (renewal noise excluded), feeding the "repeat failure"
 * indicator. A caller showing "N prior" for one row must subtract that row itself via
 * priorFailureCount(); it cannot be done here, because a customer can have several rows on the same
 * page and this map is keyed by customer, not by row.
 */
export async function countFailuresByCustomer(
  db: Db,
  accountId: string,
  stripeCustomerIds: string[],
): Promise<Record<string, number>> {
  // A guest one-time payment has no customer id; "" would count every guest as one customer's repeat failures.
  const known = stripeCustomerIds.filter(Boolean);
  if (known.length === 0) return {};
  const rows = await db
    .select({ stripeCustomerId: failedPayments.stripeCustomerId })
    .from(failedPayments)
    .where(
      and(
        byAccountActive(failedPayments.accountId, failedPayments.deletedAt, accountId),
        eq(failedPayments.isRenewalNoise, false),
        inList(failedPayments.stripeCustomerId, known),
      ),
    );
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.stripeCustomerId] = (counts[r.stripeCustomerId] ?? 0) + 1;
  return counts;
}

// A step that ran and took effect (NO_EFFECT_RESULTS). A bare `result not in (...)` would drop a row whose result IS
// NULL, because SQL reads that comparison as NULL: an executed step that has not yet recorded a result is a
// legitimately counted send, so it must survive.
export function tookEffectResult(): SQL {
  return or(isNull(recoverySteps.result), notInArray(recoverySteps.result, NO_EFFECT_RESULTS))!;
}

/** Email steps that mailed the customer (renewal noise excluded), with their failure's decline category. */
export async function listExecutedEmailSteps(
  db: Db,
  accountId: string,
): Promise<
  {
    declineCategory: DeclineCategory;
    executedAt: Date | null;
    openedAt: Date | null;
    /** The first click, null when it was marked suspect: like attribution, the rates count human clicks only. */
    clickedAt: Date | null;
  }[]
> {
  const rows = await db
    .select({
      declineCategory: failedPayments.declineCategory,
      executedAt: recoverySteps.executedAt,
      openedAt: recoverySteps.openedAt,
      clickedAt: recoverySteps.clickedAt,
      clickSuspectReason: recoverySteps.clickSuspectReason,
    })
    .from(recoverySteps)
    .innerJoin(failedPayments, eq(failedPayments.id, recoverySteps.failedPaymentId))
    .where(
      and(
        eq(recoverySteps.accountId, accountId),
        eq(failedPayments.isRenewalNoise, false),
        likeStartsWith(recoverySteps.stepType, "email_"),
        sql`${recoverySteps.executedAt} is not null`,
        tookEffectResult(),
      ),
    );
  return rows.map(({ clickSuspectReason, ...r }) => ({
    ...r,
    clickedAt: clickSuspectReason ? null : r.clickedAt,
    declineCategory: r.declineCategory as DeclineCategory,
  }));
}

/** Win-back sequences reactivated on/after `cutoffMs` (all time when null), for reactivated revenue. */
export async function listReactivatedWinbacks(
  db: Db,
  accountId: string,
  cutoffMs: number | null,
): Promise<{ amountCents: number | null; currency: string | null }[]> {
  return db
    .select({ amountCents: winBackSequences.amountCents, currency: winBackSequences.currency })
    .from(winBackSequences)
    .where(
      and(
        eq(winBackSequences.accountId, accountId),
        eq(winBackSequences.status, "reactivated"),
        onOrAfter(winBackSequences.reactivatedAt, cutoffMs),
      ),
    );
}

/** Win-back sequences active now: current state, so not windowed. */
export async function countActiveWinbacks(db: Db, accountId: string): Promise<number> {
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)` })
    .from(winBackSequences)
    .where(and(eq(winBackSequences.accountId, accountId), eq(winBackSequences.status, "active")));
  return Number(n);
}

export interface ConnectionSummary {
  name: string | null;
  stripeUserId: string;
  connectedAt: Date | null;
  lastWebhookAt: Date | null;
  mrrEstimateCents: number | null;
}

export interface DashboardOnboardingProfile {
  notificationEmail: string | null;
  onboardingCompleted: boolean;
  liveSendsEnabled: boolean;
  /** The sender name on the primary, still-connected Stripe connection. */
  senderName: string | null;
}

export async function getDashboardOnboardingProfile(
  db: Db,
  accountId: string,
): Promise<DashboardOnboardingProfile> {
  const [[account], [connection]] = await Promise.all([
    db
      .select({
        notificationEmail: accounts.notificationEmail,
        onboardingCompleted: accounts.onboardingCompleted,
        liveSendsEnabled: accounts.liveSendsEnabled,
      })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1),
    db
      .select({ senderName: stripeConnections.senderName })
      .from(stripeConnections)
      .where(activePrimaryConnectionWhere(accountId))
      .limit(1),
  ]);
  return {
    notificationEmail: account?.notificationEmail ?? null,
    onboardingCompleted: account?.onboardingCompleted ?? false,
    liveSendsEnabled: account?.liveSendsEnabled ?? false,
    senderName: connection?.senderName ?? null,
  };
}

/** The account's primary, still-connected Stripe connection plus the account fields the dashboard header needs. Null when nothing is connected. */
export async function getConnectionSummary(
  db: Db,
  accountId: string,
): Promise<ConnectionSummary | null> {
  const [[account], [connection]] = await Promise.all([
    db
      .select({ name: accounts.name, mrrEstimateCents: accounts.mrrEstimateCents })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1),
    db
      .select({
        stripeUserId: stripeConnections.stripeUserId,
        connectedAt: stripeConnections.connectedAt,
        lastWebhookAt: stripeConnections.lastWebhookAt,
      })
      .from(stripeConnections)
      .where(activePrimaryConnectionWhere(accountId))
      .limit(1),
  ]);
  if (!connection) return null;
  return {
    name: account?.name ?? null,
    stripeUserId: connection.stripeUserId,
    connectedAt: connection.connectedAt,
    lastWebhookAt: connection.lastWebhookAt,
    mrrEstimateCents: account?.mrrEstimateCents ?? null,
  };
}

interface RecoveredAmountRow {
  amountCents: number;
  refundedCents: number;
  currency: string;
}

const RECOVERED_AMOUNT_FIELDS = {
  amountCents: recoveredPayments.amountCents,
  refundedCents: recoveredPayments.refundedCents,
  currency: recoveredPayments.currency,
};

/** Billable, matured recoveries on/after `windowStartMs` (all time when null), for the ROI widget: the billing run's own predicate (app/db/billable.ts), less any fee an exemption forgave. */
export async function listBillableRecoveredForRoi(
  db: Db,
  accountId: string,
  nowMs: number,
  windowStartMs: number | null,
): Promise<RecoveredAmountRow[]> {
  return db
    .select(RECOVERED_AMOUNT_FIELDS)
    .from(recoveredPayments)
    .where(
      and(
        billableRecoveryRowConditions(accountId, nowMs),
        // A row already invoiced stays, whatever exemption came later; one not yet
        // invoiced stays only while no billing exemption has forgiven its fee
        // (app/db/billable.ts, exemptionDidNotForgiveRecovery), since it will never be billed.
        or(
          exists(
            db
              .select({ one: sql`1` })
              .from(billingLineItems)
              .where(eq(billingLineItems.recoveredPaymentId, recoveredPayments.id)),
          ),
          exemptionDidNotForgiveRecovery(nowMs),
        ),
        onOrAfter(recoveredPayments.recoveredAt, windowStartMs),
      ),
    );
}

/** Standing attributed recoveries since `sinceMs`, for the ROI panel's "This month": NO maturity filter, so a recovery made this month shows this month. Display only; billing never reads it. */
export async function listAttributedRecoveredSince(
  db: Db,
  accountId: string,
  sinceMs: number,
): Promise<RecoveredAmountRow[]> {
  return db
    .select(RECOVERED_AMOUNT_FIELDS)
    .from(recoveredPayments)
    .where(
      and(
        standingAttributedRecoveryConditions(accountId),
        gte(recoveredPayments.recoveredAt, new Date(sinceMs)),
      ),
    );
}

export interface DeliverabilityCounts {
  sent: number;
  bounced: number;
  complaints: number;
}

/**
 * The deliverability panel's figures since `cutoffMs` (all time when null): emails this account
 * sent (email_sends, status sent) and the bounce and complaint suppressions recorded against it.
 */
export async function getDeliverabilityCounts(
  db: Db,
  accountId: string,
  cutoffMs: number | null,
): Promise<DeliverabilityCounts> {
  const suppressed = (reason: string) =>
    db
      .select({ n: count() })
      .from(emailSuppressions)
      .where(
        and(
          eq(emailSuppressions.accountId, accountId),
          eq(emailSuppressions.reason, reason),
          onOrAfter(emailSuppressions.suppressedAt, cutoffMs),
        ),
      );
  const [[sent], [bounced], [complaints]] = await Promise.all([
    db
      .select({ n: count() })
      .from(emailSends)
      .where(
        and(
          eq(emailSends.accountId, accountId),
          eq(emailSends.status, "sent"),
          onOrAfter(emailSends.sentAt, cutoffMs),
        ),
      ),
    suppressed(SUPPRESSION_REASON.bounce),
    suppressed(SUPPRESSION_REASON.complaint),
  ]);
  return { sent: sent?.n ?? 0, bounced: bounced?.n ?? 0, complaints: complaints?.n ?? 0 };
}

/** The account's last recovery (renewal noise excluded), ever: not windowed. */
export async function getMostRecentRecoveryAt(db: Db, accountId: string): Promise<Date | null> {
  const rows = await db
    .select({ recoveredAt: recoveredPayments.recoveredAt })
    .from(recoveredPayments)
    .innerJoin(failedPayments, eq(failedPayments.id, recoveredPayments.failedPaymentId))
    .where(
      and(eq(recoveredPayments.accountId, accountId), eq(failedPayments.isRenewalNoise, false)),
    )
    .orderBy(desc(recoveredPayments.recoveredAt))
    .limit(1);
  return rows[0]?.recoveredAt ?? null;
}

export interface UpcomingStepRow {
  id: string;
  stepType: string;
  scheduledAt: Date;
  customerName: string | null;
  customerEmail: string;
  amountCents: number;
  currency: string;
}

const UPCOMING_STEPS_LIMIT = 8;

/** Unexecuted steps scheduled within [now, now + withinMs], soonest first, with their payment's customer and
 *  amount, for the RecoveryQueue. Not windowed: "coming up next" is relative to now. */
export async function listUpcomingSteps(
  db: Db,
  accountId: string,
  nowMs: number,
  withinMs: number,
): Promise<UpcomingStepRow[]> {
  const now = new Date(nowMs);
  const until = new Date(nowMs + withinMs);
  return db
    .select({
      id: recoverySteps.id,
      stepType: recoverySteps.stepType,
      scheduledAt: recoverySteps.scheduledAt,
      customerName: failedPayments.customerName,
      customerEmail: failedPayments.customerEmail,
      amountCents: failedPayments.amountCents,
      currency: failedPayments.currency,
    })
    .from(recoverySteps)
    .innerJoin(failedPayments, eq(failedPayments.id, recoverySteps.failedPaymentId))
    .where(
      and(
        eq(recoverySteps.accountId, accountId),
        // What the cron will send: pending (stepDueCondition's pieces) on a still-active, undeleted payment.
        stepPendingCondition(),
        eq(failedPayments.status, "active"),
        isNull(failedPayments.deletedAt),
        gte(recoverySteps.scheduledAt, now),
        lte(recoverySteps.scheduledAt, until),
      ),
    )
    .orderBy(asc(recoverySteps.scheduledAt))
    .limit(UPCOMING_STEPS_LIMIT);
}
