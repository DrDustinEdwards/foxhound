import { logEvent } from "@dustinedwards/site-runtime/log";
import {
  and,
  asc,
  eq,
  getTableColumns,
  gt,
  isNotNull,
  isNull,
  lte,
  not,
  notExists,
  notInArray,
  sql,
} from "drizzle-orm";

import { accounts, disputeApprovals, disputes, getDb } from "~/db";
import { beganWhileOverdue } from "~/lib/billing/overdue";
import { HOUR_MS, MINUTE_MS } from "~/lib/constants";
import { accountProcessingEligibleCondition } from "~/lib/cron/due-steps";
import {
  DISPUTE_AUTO_SUBMIT_HOURS,
  NO_DISPUTE_CONNECTION,
  SUBMITTED_OR_RESOLVED,
} from "~/lib/disputes/approval";
import {
  buildReleaseApproval,
  buildSubmissionConfirmationBatch,
} from "~/lib/disputes/approval.server";
import { hasNarrative } from "~/lib/disputes/detail";
import {
  sendDisputeAutoSubmitFailedNotice,
  sendDisputeAutoSubmittedNotice,
} from "~/lib/disputes/notices.server";
import {
  approveAndSubmitDispute,
  getConnectionCredential,
  getDisputeDetail,
} from "~/lib/disputes/queries.server";
import { SUBMITTED_AUTOMATICALLY } from "~/lib/disputes/labels";
import { redraftDisputeEvidence } from "~/lib/disputes/redraft.server";
import { disputeSubmitterAtStripe } from "~/lib/disputes/submission";
import { recordOutcome } from "~/lib/engine/outcomes";

// DISPUTE AUTO-SUBMIT, opt-in and off by default. One dispute's failure never
// stops the rest.
//
// This job submits through approveAndSubmitDispute, the same path the dispute
// page's Approve and submit uses: Phase A writes the dispute_approvals row,
// naming that person, with standing_opt_in_at set to when they opted in; Phase
// B submits to Stripe; Phase C marks the dispute submitted (submitted_by
// foxhound_auto) only after Stripe accepts. An approval left with no submission
// (the run died, or Stripe never answered) is taken up again by a later run,
// which asks Stripe first whether it has the evidence. Once Stripe's webhook has
// said it does, recordUnwrittenSubmissions writes it down, whoever approved it.

const DISPUTE_AUTO_SUBMIT_BATCH_LIMIT = 100;
/** An approval this new may still be at Stripe, sent by the merchant's own press. */
const IN_FLIGHT_MINUTES = 10;
/** How long a dispute with no written response waits for one to be drafted before it goes without. */
const DRAFT_RETRY_HOURS = 2;

export interface DisputeAutoSubmitRun {
  considered: number;
  submitted: number;
  failed: number;
}

/** `onlyId` asks the same question of one dispute, so each is judged again just before it is sent. */
async function dueForAutoSubmit(env: Env, now: Date, onlyId?: string) {
  const db = getDb(env);
  return db
    .select({
      id: disputes.id,
      accountId: disputes.accountId,
      stripeDisputeId: disputes.stripeDisputeId,
      stripeConnectionId: disputes.stripeConnectionId,
      evidenceDeadline: disputes.evidenceDeadline,
      optInUserId: accounts.disputeAutoSubmitByUserId,
      optInEmail: accounts.disputeAutoSubmitByEmail,
      optInAt: accounts.disputeAutoSubmitAt,
    })
    .from(disputes)
    .innerJoin(accounts, eq(accounts.id, disputes.accountId))
    .where(
      and(
        onlyId === undefined ? undefined : eq(disputes.id, onlyId),
        notInArray(disputes.state, [...SUBMITTED_OR_RESOLVED]),
        isNull(disputes.submittedAt),
        eq(disputes.status, "needs_response"),
        gt(disputes.evidenceDeadline, now),
        lte(
          disputes.evidenceDeadline,
          new Date(now.getTime() + DISPUTE_AUTO_SUBMIT_HOURS * HOUR_MS),
        ),
        isNotNull(disputes.stripeConnectionId),
        eq(accounts.disputeAutoSubmit, true),
        isNotNull(accounts.disputeAutoSubmitAt),
        isNotNull(accounts.disputeAutoSubmitByEmail),
        eq(accounts.disputesEnabled, true),
        accountProcessingEligibleCondition(),
        not(beganWhileOverdue(disputes.accountId, disputes.createdAt)),
        notExists(
          db
            .select({ one: sql`1` })
            .from(disputeApprovals)
            .where(
              and(
                eq(disputeApprovals.disputeId, disputes.id),
                gt(
                  disputeApprovals.approvedAt,
                  new Date(now.getTime() - IN_FLIGHT_MINUTES * MINUTE_MS),
                ),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(disputes.evidenceDeadline))
    .limit(DISPUTE_AUTO_SUBMIT_BATCH_LIMIT);
}

type DueDispute = Awaited<ReturnType<typeof dueForAutoSubmit>>[number];

export async function runDisputeAutoSubmit(
  env: Env,
  now: Date,
  cronRunId: string | null = null,
): Promise<DisputeAutoSubmitRun> {
  await recordUnwrittenSubmissions(env, now, cronRunId);
  const result: DisputeAutoSubmitRun = { considered: 0, submitted: 0, failed: 0 };
  for (const listed of await dueForAutoSubmit(env, now)) {
    // The list is minutes old by its last dispute: the merchant may have turned this off, or answered it.
    const [dispute] = await dueForAutoSubmit(env, now, listed.id);
    if (!dispute) continue;
    result.considered++;
    try {
      if (await autoSubmitOne(env, now, cronRunId, dispute)) result.submitted++;
      else result.failed++;
    } catch (err) {
      result.failed++;
      logEvent(
        "dispute_auto_submit_failed",
        { dispute_id: dispute.id, error: err },
        { level: "error" },
      );
      await tellNotSubmitted(
        env,
        dispute,
        "Something went wrong while submitting. Foxhound keeps trying until the deadline.",
        cronRunId,
      );
    }
  }
  return result;
}

/** Submissions Stripe took and Foxhound never recorded, because the run or the page's request died in between. Unrecorded,
 *  a win is never billed and the merchant is left thinking nothing was sent. */
async function recordUnwrittenSubmissions(env: Env, now: Date, cronRunId: string | null) {
  const db = getDb(env);
  const unwritten = await db
    .select({
      approval: getTableColumns(disputeApprovals),
      stripeDisputeId: disputes.stripeDisputeId,
      stripeConnectionId: disputes.stripeConnectionId,
      evidenceDeadline: disputes.evidenceDeadline,
    })
    .from(disputeApprovals)
    .innerJoin(disputes, eq(disputes.id, disputeApprovals.disputeId))
    .where(
      and(
        isNull(disputes.submittedAt),
        gt(disputes.stripeSubmissionCount, 0),
        lte(disputeApprovals.approvedAt, new Date(now.getTime() - IN_FLIGHT_MINUTES * MINUTE_MS)),
      ),
    )
    .limit(DISPUTE_AUTO_SUBMIT_BATCH_LIMIT);
  for (const { approval, ...dispute } of unwritten) {
    const { approvedByEmail } = approval;
    try {
      const connection =
        dispute.stripeConnectionId &&
        (await getConnectionCredential(db, dispute.stripeConnectionId));
      if (!connection || !approvedByEmail) continue;
      const submitter = await disputeSubmitterAtStripe(env, { ...dispute, connection });
      if (submitter !== "foxhound") {
        await buildReleaseApproval(db, approval);
        continue;
      }
      await db.batch(
        buildSubmissionConfirmationBatch(db, {
          approval: { ...approval, approvedByEmail },
          submittedBy: approval.standingOptInAt ? SUBMITTED_AUTOMATICALLY : approvedByEmail,
          submittedAt: approval.approvedAt,
        }),
      );
      if (approval.standingOptInAt)
        await reportSubmitted(env, { ...dispute, ...approval, id: approval.disputeId }, cronRunId);
    } catch (err) {
      logEvent(
        "dispute_submission_unrecorded",
        { dispute_id: approval.disputeId, error: err },
        { level: "error" },
      );
    }
  }
}

const tellNotSubmitted = (
  env: Env,
  { id: disputeId, accountId }: DueDispute,
  problem: string,
  cronRunId: string | null,
) => sendDisputeAutoSubmitFailedNotice(env, { accountId, disputeId, problem, cronRunId });

/** The outcome and the merchant's email for an automatic submission, each once per dispute. */
async function reportSubmitted(
  env: Env,
  dispute: Pick<DueDispute, "id" | "accountId" | "stripeDisputeId" | "evidenceDeadline"> & {
    approvedAt: Date;
  },
  cronRunId: string | null,
) {
  await recordOutcome(env, {
    accountId: dispute.accountId,
    product: "disputes",
    eventType: "dispute_auto_submitted",
    eventData: {
      dispute_id: dispute.stripeDisputeId,
      hours_left_at_submit: Math.round(hoursLeft(dispute.evidenceDeadline, dispute.approvedAt)),
    },
    outcome: "submitted",
    outcomeAt: dispute.approvedAt,
    idempotencyKey: `dispute_auto_submitted:${dispute.id}`,
  });
  // Never throws; a mail failure does not unwind the submission.
  await sendDisputeAutoSubmittedNotice(env, {
    accountId: dispute.accountId,
    disputeId: dispute.id,
    cronRunId,
  });
}

const hoursLeft = (deadline: Date | null, at: Date) =>
  ((deadline ?? at).getTime() - at.getTime()) / HOUR_MS;

/** One automatic submission. True when Stripe took it and it is recorded. */
async function autoSubmitOne(
  env: Env,
  now: Date,
  cronRunId: string | null,
  dispute: DueDispute,
): Promise<boolean> {
  const db = getDb(env);
  const connection = dispute.stripeConnectionId
    ? await getConnectionCredential(db, dispute.stripeConnectionId)
    : null;
  let detail = await getDisputeDetail(db, dispute.accountId, dispute.id);
  if (!connection || !detail || !dispute.optInEmail || !dispute.optInAt) {
    console.error(
      `dispute auto-submit skipped dispute ${dispute.id}: no Stripe connection or opt-in`,
    );
    await tellNotSubmitted(env, dispute, NO_DISPUTE_CONNECTION, cronRunId);
    return false;
  }
  // Taken in with no draft (the merchant's bill was overdue, or the draft failed): written now, before it is submitted.
  if (!detail.approval && !hasNarrative(detail.evidence)) {
    try {
      await redraftDisputeEvidence(env, dispute.accountId, detail.dispute, detail.evidence, now);
      detail = (await getDisputeDetail(db, dispute.accountId, dispute.id)) ?? detail;
    } catch (err) {
      logEvent("dispute_redraft_failed", { error: err }, { level: "error" });
    }
    if (
      !hasNarrative(detail.evidence) &&
      hoursLeft(dispute.evidenceDeadline, now) > DISPUTE_AUTO_SUBMIT_HOURS - DRAFT_RETRY_HOURS
    ) {
      return false;
    }
  }

  // The merchant's own approval that never reached Stripe is finished as theirs, not as an automatic one.
  const own = detail.approval?.standingOptInAt ? null : detail.approval;
  const submission = await approveAndSubmitDispute(
    db,
    env,
    {
      disputeId: dispute.id,
      accountId: dispute.accountId,
      stripeDisputeId: dispute.stripeDisputeId,
      connection,
      approvedByUserId: own ? own.approvedByUserId : dispute.optInUserId,
      approvedByEmail: own?.approvedByEmail ?? dispute.optInEmail,
      approvedAt: now,
      standingOptInAt: own ? null : dispute.optInAt,
    },
    detail.evidence,
  );
  if (submission.status === "error") {
    logEvent(
      "dispute_auto_submit_refused",
      { dispute_id: dispute.id, message: submission.message },
      { level: "error" },
    );
    await tellNotSubmitted(env, dispute, submission.message, cronRunId);
    return false;
  }

  if (!own) await reportSubmitted(env, { ...dispute, approvedAt: now }, cronRunId);
  return true;
}

export function describeDisputeAutoSubmitRun(r: DisputeAutoSubmitRun): string {
  return `${r.considered} due for auto-submit, ${r.submitted} submitted, ${r.failed} failed`;
}
