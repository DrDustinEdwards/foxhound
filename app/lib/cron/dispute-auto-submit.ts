import { logEvent } from "@dustinedwards/site-runtime/log";
import {
  and,
  asc,
  eq,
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
import { redraftDisputeEvidence } from "~/lib/disputes/redraft.server";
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
// which asks Stripe first whether it has the evidence.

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

/** Disputes due an automatic submission at `now`, soonest deadline first. */
async function dueForAutoSubmit(env: Env, now: Date) {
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
  const result: DisputeAutoSubmitRun = { considered: 0, submitted: 0, failed: 0 };
  for (const dispute of await dueForAutoSubmit(env, now)) {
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

/** Never throws, and emails once per dispute, however many runs fail. */
const tellNotSubmitted = (
  env: Env,
  { id: disputeId, accountId }: DueDispute,
  problem: string,
  cronRunId: string | null,
) => sendDisputeAutoSubmitFailedNotice(env, { accountId, disputeId, problem, cronRunId });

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
  const hoursLeft =
    ((dispute.evidenceDeadline?.getTime() ?? now.getTime()) - now.getTime()) / HOUR_MS;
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
      hoursLeft > DISPUTE_AUTO_SUBMIT_HOURS - DRAFT_RETRY_HOURS
    ) {
      return false;
    }
  }

  const submission = await approveAndSubmitDispute(
    db,
    env,
    {
      disputeId: dispute.id,
      accountId: dispute.accountId,
      stripeDisputeId: dispute.stripeDisputeId,
      connection,
      approvedByUserId: dispute.optInUserId,
      approvedByEmail: dispute.optInEmail,
      approvedAt: now,
      standingOptInAt: dispute.optInAt,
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

  await recordOutcome(env, {
    accountId: dispute.accountId,
    product: "disputes",
    eventType: "dispute_auto_submitted",
    eventData: { dispute_id: dispute.stripeDisputeId, hours_left_at_submit: Math.round(hoursLeft) },
    outcome: "submitted",
    outcomeAt: now,
    idempotencyKey: `dispute_auto_submitted:${dispute.id}`,
  });
  // Never throws; a mail failure does not unwind the submission.
  await sendDisputeAutoSubmittedNotice(env, {
    accountId: dispute.accountId,
    disputeId: dispute.id,
    cronRunId,
  });
  return true;
}

export function describeDisputeAutoSubmitRun(r: DisputeAutoSubmitRun): string {
  return `${r.considered} due for auto-submit, ${r.submitted} submitted, ${r.failed} failed`;
}
