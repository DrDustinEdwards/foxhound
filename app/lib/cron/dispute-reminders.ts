import { and, asc, eq, gte, isNotNull, isNull, lt, not, notInArray, sql } from "drizzle-orm";

import { accountEvents, accounts, disputes, getDb, integrations, type Db } from "~/db";
import { SUBMITTED_OR_RESOLVED } from "~/lib/disputes/approval";
import { notAnsweredInStripe } from "~/lib/disputes/approval.server";
import { REMINDER_BANDS, reminderKey, type ReminderBucket } from "~/lib/disputes/notices";
import { sendDisputeReminderNotice } from "~/lib/disputes/notices.server";
import { recordOutcome } from "~/lib/engine/outcomes";
import { noticeUnsent } from "~/lib/email/claims";
import { addressBlocked } from "~/lib/email/suppression";
import { accountProcessingEligibleCondition } from "~/lib/cron/due-steps";
import { HOUR_MS } from "~/lib/constants";

// Dispute deadline reminders. The query excludes a dispute whose claim for the band stands (sent or in flight), so a
// reminded one is never selected again.

export const DISPUTE_REMINDERS_CRON_NAME = "dispute-reminders";

const DISPUTE_REMINDER_BATCH_LIMIT = 100;

export interface DisputeReminderRun {
  considered: number;
  sent: number;
  skipped: number;
  failed: number;
}

/** Soonest deadline first. */
async function dueInBand(env: Env, now: Date, band: (typeof REMINDER_BANDS)[number]) {
  const db = getDb(env);
  return db
    .select({
      id: disputes.id,
      accountId: disputes.accountId,
      stripeDisputeId: disputes.stripeDisputeId,
      evidenceDeadline: disputes.evidenceDeadline,
      autoSubmit: accounts.disputeAutoSubmit,
    })
    .from(disputes)
    .innerJoin(accounts, eq(accounts.id, disputes.accountId))
    .where(
      and(
        notInArray(disputes.state, [...SUBMITTED_OR_RESOLVED]),
        isNull(disputes.submittedAt),
        notAnsweredInStripe,
        isNotNull(disputes.evidenceDeadline),
        gte(disputes.evidenceDeadline, new Date(now.getTime() + band.fromHours * HOUR_MS)),
        lt(disputes.evidenceDeadline, new Date(now.getTime() + band.toHours * HOUR_MS)),
        accountProcessingEligibleCondition(),
        isNotNull(accounts.notificationEmail),
        eq(accounts.liveSendsEnabled, true),
        // reminderKey in SQL.
        noticeUnsent(db, sql`${reminderKey(band.eventType, "")} || ${disputes.id}`, now),
        not(addressBlocked(db, accounts.notificationEmail, accounts.id)),
      ),
    )
    .orderBy(asc(disputes.evidenceDeadline))
    .limit(DISPUTE_REMINDER_BATCH_LIMIT);
}

/** Tells the account's connected tools, once a band and whether or not the owner is emailed. */
export async function queueDueSoon(db: Db, now: Date, band: (typeof REMINDER_BANDS)[number]) {
  const from = now.getTime() + band.fromHours * HOUR_MS;
  const to = now.getTime() + band.toHours * HOUR_MS;
  await db.run(sql`
    INSERT INTO ${accountEvents} (id, account_id, type, subject_id, occurred_at)
    SELECT lower(hex(randomblob(16))), d.account_id, 'dispute.due_soon', d.id, ${now.getTime()}
    FROM ${disputes} d
    WHERE d.evidence_deadline >= ${from} AND d.evidence_deadline < ${to}
      AND d.submitted_at IS NULL AND coalesce(d.stripe_submission_count, 0) = 0
      AND d.state NOT IN (${sql.join(
        SUBMITTED_OR_RESOLVED.map((state) => sql`${state}`),
        sql`, `,
      )})
      AND EXISTS (SELECT 1 FROM ${integrations} i WHERE i.account_id = d.account_id
        AND i.disabled_at IS NULL AND instr(i.events, '"dispute.due_soon"') > 0)
      AND NOT EXISTS (SELECT 1 FROM ${accountEvents} e WHERE e.subject_id = d.id
        AND e.type = 'dispute.due_soon'
        AND e.occurred_at > d.evidence_deadline - ${band.toHours * HOUR_MS})`);
}

export async function runDisputeReminders(
  env: Env,
  now: Date,
  cronRunId: string | null = null,
): Promise<DisputeReminderRun> {
  const result: DisputeReminderRun = { considered: 0, sent: 0, skipped: 0, failed: 0 };
  for (const band of REMINDER_BANDS) {
    await queueDueSoon(getDb(env), now, band);
    const bucket: ReminderBucket = { eventType: band.eventType, daysLeft: band.daysLeft };
    for (const dispute of await dueInBand(env, now, band)) {
      await remindOne(env, now, cronRunId, bucket, dispute, result);
    }
  }
  return result;
}

async function remindOne(
  env: Env,
  now: Date,
  cronRunId: string | null,
  bucket: ReminderBucket,
  dispute: {
    id: string;
    accountId: string;
    stripeDisputeId: string;
    evidenceDeadline: Date | null;
    autoSubmit: boolean | null;
  },
  result: DisputeReminderRun,
): Promise<void> {
  const hoursLeft =
    ((dispute.evidenceDeadline?.getTime() ?? now.getTime()) - now.getTime()) / HOUR_MS;
  result.considered++;

  const outcome = await sendDisputeReminderNotice(env, {
    accountId: dispute.accountId,
    disputeId: dispute.id,
    bucket,
    cronRunId,
  });
  if (outcome.kind === "error" || (outcome.kind === "sent" && outcome.result.status === "failed")) {
    result.failed++;
    return;
  }
  if (outcome.kind !== "sent" || outcome.result.status !== "sent") {
    result.skipped++;
    return;
  }
  result.sent++;
  await recordOutcome(env, {
    accountId: dispute.accountId,
    product: "disputes",
    eventType: bucket.eventType,
    eventData: {
      dispute_id: dispute.stripeDisputeId,
      hours_left: Math.round(hoursLeft),
      auto_submit: dispute.autoSubmit ?? false,
    },
    outcome: "sent",
    outcomeAt: now,
    idempotencyKey: reminderKey(bucket.eventType, dispute.id),
  });
}

export function describeDisputeReminderRun(r: DisputeReminderRun): string {
  return `${r.considered} due, ${r.sent} sent, ${r.skipped} skipped, ${r.failed} failed`;
}
