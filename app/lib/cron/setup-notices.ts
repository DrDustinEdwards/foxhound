import { and, eq, gt, inArray, isNotNull, isNull, lte, not, sql } from "drizzle-orm";

import { accounts, disputes, failedPayments, getDb, stripeConnections, type Db } from "~/db";
import { appOrigin } from "~/lib/app-origin";
import {
  DAY_MS,
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_STRIPE_RETRYING,
  FAILED_PAYMENT_STATUS_WAITING,
  HOUR_MS,
  RECOVERY_MAX_AGE_DAYS,
} from "~/lib/constants";
import { accountProcessingEligibleCondition } from "~/lib/cron/due-steps";
import { openDisputesWhere } from "~/lib/dashboard/console.server";
import { noticeUnsent } from "~/lib/email/claims";
import { processEmailJob } from "~/lib/email/dispatch";
import { addressBlocked } from "~/lib/email/suppression";
import { recoveryFooterNote, type EmailNotice } from "~/lib/email/templates";
import { type CurrencyAmount, formatAmounts, groupSumByCurrency } from "~/lib/money/totals";
import { SETUP_PATH } from "~/lib/nav/paths";
import { readHistory } from "~/lib/webhooks/missed-events.server";

// THE MERCHANT'S SETUP MAIL: one after connecting Stripe, saying what was found and whether recovery is on, then one
// reminder after 2 days and one after 7 while recovery has never been on. Each goes out once per account and only inside
// its own window, so an account connected long ago gets none of them and nothing follows the last.

export const SETUP_NOTICES_CRON_NAME = "setup-notices";

const FROM_NAME = "Foxhound";
const BATCH_LIMIT = 100;
/** History parts read in one run, each up to 200 events; the rest wait for the next run, five minutes on. */
const HISTORY_READS_PER_RUN = 5;

/** The three notices, by the connection's age. The first leaves time to finish /setup, so it seldom says "off" to someone still there. */
const NOTICES = [
  { kind: "connected", fromMs: HOUR_MS, toMs: 2 * DAY_MS },
  { kind: "reminder", fromMs: 2 * DAY_MS, toMs: 3 * DAY_MS },
  { kind: "last_reminder", fromMs: 7 * DAY_MS, toMs: 8 * DAY_MS },
] as const;
export type SetupNoticeKind = (typeof NOTICES)[number]["kind"];

interface Found {
  payments: number;
  totals: CurrencyAmount[];
  disputes: number;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function setupNoticeContent(
  kind: SetupNoticeKind,
  recoveryOn: boolean,
  found: Found,
  baseUrl: string,
  now: Date,
): { fromName: string; subject: string; notice: EmailNotice; footerNote: string } {
  const failed = `${plural(found.payments, "failed payment")} worth ${formatAmounts(found.totals)}`;
  const parts = [
    ...(found.payments > 0 ? [failed] : []),
    ...(found.disputes > 0 ? [plural(found.disputes, "open dispute")] : []),
  ];
  const foundLine =
    parts.length > 0
      ? `Foxhound found ${parts.join(" and ")} in your Stripe account.`
      : "Foxhound found no failed payments or open disputes in your Stripe account.";
  const setUp = { label: "Set up recovery", url: `${baseUrl}${SETUP_PATH}` };
  const off =
    "Recovery is off. No customer is emailed and no card is retried until you turn it on.";
  const content: { subject: string; body: string[]; action: EmailNotice["action"] } =
    kind === "connected"
      ? {
          subject: "Your Stripe account is connected",
          body: [
            foundLine,
            recoveryOn
              ? "Recovery is on. Foxhound retries cards and emails customers when a payment fails."
              : off,
          ],
          action: recoveryOn ? { label: "Open Foxhound", url: `${baseUrl}/console` } : setUp,
        }
      : {
          subject: "Recovery is still off",
          body: [
            foundLine,
            off,
            `Foxhound only starts on payments that failed in the last ${RECOVERY_MAX_AGE_DAYS} days.`,
            ...(kind === "last_reminder" ? ["This is the last reminder."] : []),
          ],
          action: setUp,
        };
  return {
    fromName: FROM_NAME,
    subject: content.subject,
    notice: { title: `${content.subject}.`, body: content.body, action: content.action },
    footerNote: recoveryFooterNote(FROM_NAME, now.getUTCFullYear()),
  };
}

/** In no fixed order, so accounts Stripe will not let Foxhound read cannot use up every run's history reads. */
async function dueAccounts(db: Db, notice: (typeof NOTICES)[number], now: Date) {
  return db
    .selectDistinct({
      id: accounts.id,
      to: accounts.notificationEmail,
      recoveryOn: accounts.liveSendsEnabled,
      stripeUserId: stripeConnections.stripeUserId,
      historyReadAt: stripeConnections.historyReadAt,
    })
    .from(accounts)
    .innerJoin(stripeConnections, eq(stripeConnections.accountId, accounts.id))
    .where(
      and(
        eq(stripeConnections.livemode, true),
        isNull(stripeConnections.disconnectedAt),
        lte(stripeConnections.connectedAt, new Date(now.getTime() - notice.fromMs)),
        gt(stripeConnections.connectedAt, new Date(now.getTime() - notice.toMs)),
        notice.kind === "connected"
          ? undefined
          : and(eq(accounts.liveSendsEnabled, false), isNull(accounts.recoveryStartedAt)),
        accountProcessingEligibleCondition(),
        isNotNull(accounts.notificationEmail),
        noticeUnsent(db, sql`${noticeKey(notice.kind, "")} || ${accounts.id}`, now),
        not(addressBlocked(db, accounts.notificationEmail, accounts.id)),
      ),
    )
    .orderBy(sql`random()`)
    .limit(BATCH_LIMIT);
}

const noticeKey = (kind: SetupNoticeKind, accountId: string) => `setup-${kind}:${accountId}`;

async function readFound(db: Db, accountId: string, now: Date): Promise<Found> {
  const [payments, openDisputes] = await Promise.all([
    db
      .select({ cents: failedPayments.amountCents, currency: failedPayments.currency })
      .from(failedPayments)
      .where(
        and(
          eq(failedPayments.accountId, accountId),
          isNull(failedPayments.deletedAt),
          gt(failedPayments.detectedAt, new Date(now.getTime() - RECOVERY_MAX_AGE_DAYS * DAY_MS)),
          inArray(failedPayments.status, [
            FAILED_PAYMENT_STATUS_ACTIVE,
            FAILED_PAYMENT_STATUS_WAITING,
            FAILED_PAYMENT_STATUS_STRIPE_RETRYING,
          ]),
        ),
      ),
    db.$count(disputes, openDisputesWhere(accountId)),
  ]);
  return {
    payments: payments.length,
    totals: groupSumByCurrency(payments),
    disputes: openDisputes,
  };
}

export async function runSetupNotices(
  env: Env,
  now: Date,
  cronRunId: string | null = null,
): Promise<{ sent: number; failed: number }> {
  const db = getDb(env);
  const run = { sent: 0, failed: 0 };
  let historyReads = 0;
  for (const notice of NOTICES) {
    for (const account of await dueAccounts(db, notice, now)) {
      // What was found is only known once the account's history is in. /setup reads it; an account whose owner has not
      // been there is read here, a part per run, and its mail waits for the last one.
      if (
        account.historyReadAt === null &&
        (historyReads++ >= HISTORY_READS_PER_RUN ||
          (await readHistory(env, account.stripeUserId, true, now)) !== "done")
      ) {
        continue;
      }
      const result = await processEmailJob(env, {
        accountId: account.id,
        to: account.to!,
        ...setupNoticeContent(
          notice.kind,
          account.recoveryOn === true,
          await readFound(db, account.id, now),
          appOrigin(env),
          now,
        ),
        template: `merchant_setup_${notice.kind}`,
        audience: "merchant",
        liveSendGate: "skip",
        unsubscribeToken: "",
        physicalAddress: "",
        idempotencyKey: noticeKey(notice.kind, account.id),
        cronRunId,
      });
      if (result.status === "sent") run.sent++;
      else if (result.status === "failed") run.failed++;
    }
  }
  return run;
}
