import { dayKey } from "@dustinedwards/site-runtime/time";
import { BUSINESS_ADDRESS } from "@dustinedwards/site-runtime/business";
import { appOrigin } from "~/lib/app-origin";
import { groupSumByCurrency, type CurrencyAmount } from "~/lib/money/totals";
import { and, desc, eq, gte, isNull, isNotNull, notInArray, sql } from "drizzle-orm";
import { inList, likeStartsWith } from "@dustinedwards/site-runtime/d1";

import type { Db } from "~/db";
import { countRows } from "~/db/scope";
import {
  accounts,
  customerContext,
  disputes,
  emailSends,
  expiringCardAlerts,
  failedPayments,
  getDb,
  recoveredPayments,
  recoverySteps,
  stripeConnections,
  winBackSequences,
} from "~/db";
import { DAY_MS, FAILED_PAYMENT_STATUS_ACTIVE } from "~/lib/constants";
import { RESOLVED_DISPUTE_STATES } from "~/lib/disputes/labels";
import { processEmailJob, type EmailSendStatus } from "~/lib/email/dispatch";
import { signUnsubscribeToken } from "~/lib/email/unsubscribe-token";
import { accountProcessingEligibleCondition } from "~/lib/cron/due-steps";
import { tookEffectResult } from "~/lib/recovery/dashboard-queries.server";
import { WINBACK_STATUS } from "~/lib/recovery/winback";

import {
  DIGEST_TEMPLATE,
  digestContent,
  resolveDigestCurrency,
  type DigestNumbers,
} from "~/lib/recovery/digest-email";
import { errorMessage } from "@dustinedwards/site-runtime/log";

export const DIGEST_WINDOW_MS = 7 * DAY_MS;

/**
 * THE CLAIM WINDOW: the data window minus a day. Last week's digest row was
 * written a little after last week's trigger, so with the full seven days it
 * would still be inside the window, read as "already sent", and this week's
 * digest would skip itself.
 */
const DIGEST_CLAIM_WINDOW_MS = DIGEST_WINDOW_MS - DAY_MS;

const DIGEST_HIGH_RISK_LIMIT = 3;

const DIGEST_HIGH_RISK_MAX_SCORE = 33;

/**
 * What happened to one account's digest, by name. The send's own status from
 * processEmailJob ("sent", "suppressed", "blocked", "failed", "duplicate"),
 * "already_sent" when this week's digest is already out, and "error" when
 * building the digest threw before a send was attempted.
 */
type DigestOutcomeStatus = EmailSendStatus | "already_sent" | "error";

export interface DigestRunResult {
  sent: number;
  skipped: number;
  outcomes: { accountId: string; status: DigestOutcomeStatus }[];
}

export interface DigestAccount {
  accountId: string;
  notificationEmail: string;
  senderName: string | null;
}

/** The accounts a digest is owed to. */
export async function queryDigestAccounts(db: Db): Promise<DigestAccount[]> {
  const candidates = await db
    .select({
      accountId: accounts.id,
      notificationEmail: accounts.notificationEmail,
    })
    .from(accounts)
    .where(and(eq(accounts.digestEnabled, true), accountProcessingEligibleCondition()));

  const withEmail = candidates.filter(
    (a): a is { accountId: string; notificationEmail: string } => a.notificationEmail !== null,
  );
  if (withEmail.length === 0) return [];

  // One batch fetch of the primary connections, then a Map lookup per account, not a round-trip per account.
  const connections = await db
    .select({
      accountId: stripeConnections.accountId,
      senderName: stripeConnections.senderName,
    })
    .from(stripeConnections)
    .where(
      and(
        inList(
          stripeConnections.accountId,
          withEmail.map((a) => a.accountId),
        ),
        eq(stripeConnections.isPrimary, true),
        isNull(stripeConnections.disconnectedAt),
      ),
    );
  const byAccount = new Map(connections.map((c) => [c.accountId, c.senderName]));

  return withEmail
    .filter((a) => byAccount.has(a.accountId))
    .map((a) => ({
      accountId: a.accountId,
      notificationEmail: a.notificationEmail,
      senderName: byAccount.get(a.accountId) ?? null,
    }));
}

async function hasDigestThisWeek(db: Db, accountId: string, windowStart: Date): Promise<boolean> {
  const rows = await db
    .select({ id: emailSends.id })
    .from(emailSends)
    .where(
      and(
        eq(emailSends.accountId, accountId),
        eq(emailSends.template, DIGEST_TEMPLATE),
        gte(emailSends.createdAt, windowStart),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Every number on the digest, from the tables that answer it. */
export async function collectDigestNumbers(
  db: Db,
  accountId: string,
  windowStart: Date,
): Promise<
  DigestNumbers & {
    highRisk: { name: string; mrrCents: number | null; currency: string | null }[];
    personalOutreachCount: number;
  }
> {
  const [
    failedRows,
    recoveredRows,
    activeCount,
    emailsSent,
    winBackCount,
    expiringCardCount,
    disputeRows,
  ] = await Promise.all([
    db
      .select({ amountCents: failedPayments.amountCents, currency: failedPayments.currency })
      .from(failedPayments)
      .where(
        and(
          eq(failedPayments.accountId, accountId),
          isNull(failedPayments.deletedAt),
          gte(failedPayments.detectedAt, windowStart),
        ),
      ),
    db
      .select({
        amountCents: recoveredPayments.amountCents,
        currency: recoveredPayments.currency,
      })
      .from(recoveredPayments)
      .where(
        and(
          eq(recoveredPayments.accountId, accountId),
          isNull(recoveredPayments.deletedAt),
          gte(recoveredPayments.recoveredAt, windowStart),
        ),
      ),
    countRows(
      db,
      failedPayments,
      and(
        eq(failedPayments.accountId, accountId),
        isNull(failedPayments.deletedAt),
        eq(failedPayments.status, FAILED_PAYMENT_STATUS_ACTIVE),
      ),
    ),
    countRows(
      db,
      recoverySteps,
      and(
        eq(recoverySteps.accountId, accountId),
        isNull(recoverySteps.deletedAt),
        isNotNull(recoverySteps.executedAt),
        likeStartsWith(recoverySteps.stepType, "email_"),
        gte(recoverySteps.executedAt, windowStart),
        tookEffectResult(),
      ),
    ),
    countRows(
      db,
      winBackSequences,
      and(
        eq(winBackSequences.accountId, accountId),
        eq(winBackSequences.status, WINBACK_STATUS.ACTIVE),
      ),
    ),
    countRows(
      db,
      expiringCardAlerts,
      and(
        eq(expiringCardAlerts.accountId, accountId),
        isNull(expiringCardAlerts.deletedAt),
        eq(expiringCardAlerts.reason, "card_expiring"),
      ),
    ),
    db
      .select({ amountCents: disputes.amountCents, currency: disputes.currency })
      .from(disputes)
      .where(
        and(
          eq(disputes.accountId, accountId),
          notInArray(disputes.state, [...RESOLVED_DISPUTE_STATES]),
        ),
      ),
  ]);

  const [highRisk, personalOutreachCount] = await Promise.all([
    db
      .select({
        name: customerContext.customerName,
        mrrCents: customerContext.mrrContributionCents,
        currency: customerContext.currency,
      })
      .from(customerContext)
      .where(
        and(
          eq(customerContext.accountId, accountId),
          sql`${customerContext.healthScore} is not null`,
          sql`${customerContext.healthScore} <= ${DIGEST_HIGH_RISK_MAX_SCORE}`,
        ),
      )
      .orderBy(desc(customerContext.mrrContributionCents))
      .limit(DIGEST_HIGH_RISK_LIMIT),
    countRows(
      db,
      customerContext,
      and(
        eq(customerContext.accountId, accountId),
        eq(customerContext.recommendedAction, "personal_outreach"),
      ),
    ),
  ]);

  return {
    totalFailed: failedRows.length,
    totalRecovered: recoveredRows.length,
    recoveredRevenue: totalsOf(recoveredRows),
    atRiskRevenue: totalsOf(failedRows),
    activeCount,
    emailsSent,
    winBackCount,
    expiringCardCount,
    openDisputeCount: disputeRows.length,
    openDisputeAmounts: totalsOf(disputeRows),
    currency: resolveDigestCurrency(recoveredRows, failedRows),
    highRisk: highRisk.map((c) => ({
      name: c.name ?? "(unnamed)",
      mrrCents: c.mrrCents,
      currency: c.currency,
    })),
    personalOutreachCount,
  };
}

/** Per-currency totals of rows that may lack an amount or currency. */
function totalsOf(
  rows: { amountCents: number | null; currency: string | null }[],
): CurrencyAmount[] {
  return groupSumByCurrency(
    rows.flatMap((r) =>
      r.amountCents != null && r.currency ? [{ currency: r.currency, cents: r.amountCents }] : [],
    ),
  );
}

export async function runWeeklyDigest(env: Env, now: Date): Promise<DigestRunResult> {
  const db = getDb(env);
  const result: DigestRunResult = { sent: 0, skipped: 0, outcomes: [] };
  const record = (accountId: string, status: DigestOutcomeStatus): void => {
    result.outcomes.push({ accountId, status });
    if (status === "sent") result.sent += 1;
    else result.skipped += 1;
  };
  const windowStart = new Date(now.getTime() - DIGEST_WINDOW_MS);
  const claimWindowStart = new Date(now.getTime() - DIGEST_CLAIM_WINDOW_MS);
  const baseUrl = appOrigin(env);

  for (const account of await queryDigestAccounts(db)) {
    try {
      if (await hasDigestThisWeek(db, account.accountId, claimWindowStart)) {
        record(account.accountId, "already_sent");
        continue;
      }

      const numbers = await collectDigestNumbers(db, account.accountId, windowStart);
      const disputesActive = numbers.openDisputeCount > 0;

      const outcome = await processEmailJob(
        env,
        {
          accountId: account.accountId,
          to: account.notificationEmail,
          ...digestContent({
            ...numbers,
            senderName: account.senderName,
            disputesActive,
            highRiskCustomers: numbers.highRisk,
            personalOutreachCount: numbers.personalOutreachCount,
            now,
            baseUrl,
          }),
          template: DIGEST_TEMPLATE,
          unsubscribeToken: await signUnsubscribeToken(env, {
            email: account.notificationEmail,
            accountId: account.accountId,
            list: "digest",
          }),
          // The claim's carrier is the email_sends row this produces, keyed on
          // (account, template, window). The key here identifies the WEEK the
          // digest is for, so a redelivery within one run cannot double-send.
          idempotencyKey: `weekly-digest:${account.accountId}:${dayKey(windowStart, "UTC")}`,
          audience: "digest",
          physicalAddress: BUSINESS_ADDRESS,
          cronRunId: null,
        },
        null,
      );

      record(account.accountId, outcome.status);
    } catch (err) {
      console.error(`weekly digest failed for account ${account.accountId}:`, errorMessage(err));
      record(account.accountId, "error");
    }
  }
  return result;
}

export function describeWeeklyDigestRun(result: DigestRunResult): string {
  return `${result.sent} sent, ${result.skipped} skipped`;
}
