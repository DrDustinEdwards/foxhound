import { appOrigin } from "~/lib/app-origin";
import { BUSINESS_ADDRESS } from "@dustinedwards/site-runtime/business";
import {
  primaryConnectionValue,
  senderNameOrAccountName,
  verifiedSender,
} from "~/lib/stripe/connections.server";
import { and, asc, eq, isNull, lt, lte, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import type { Db } from "~/db";
import { accounts, getDb, stripeConnections, winBackSequences, winBackSteps } from "~/db";
import { signCardUpdateToken } from "~/lib/card-update/token";
import { processEmailJob, SendGates } from "~/lib/email/dispatch";
import { recoveryFooterNote } from "~/lib/email/templates";
import { signUnsubscribeToken } from "~/lib/email/unsubscribe-token";
import { recordOutcome } from "~/lib/engine/outcomes";
import { accountProcessingEligibleCondition } from "~/lib/cron/due-steps";

import { passesQualityGate } from "~/lib/recovery/email-generation";
import {
  buildWinbackEmail,
  winbackSubject,
  WINBACK_FALLBACKS,
  WINBACK_TEMPLATE,
} from "~/lib/recovery/winback-email";
import { generateWinbackEmail } from "~/lib/recovery/winback-generation";
import { readVoiceSamples } from "~/lib/recovery/voice-samples";
import type { Block } from "capsomer/email";
import { linksTo, storedCopyCarriesResubscribeLink } from "~/lib/recovery/update-link";
import { isLastWinbackStep, WINBACK_STATUS } from "~/lib/recovery/winback";
import { readWinbackOffer } from "~/lib/recovery/winback-offer";
import { afterTransientFailureWith } from "~/lib/recovery/step-state";
import { loadResubscribeTarget } from "~/lib/card-update/target.server";
import { canReachConnection, reachConnection } from "~/lib/stripe/connection-client";
import { HOUR_MS, SEND_MAX_ATTEMPTS } from "~/lib/constants";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";

const WINBACK_SEND_LIMIT = 100;

export interface WinbackSendResult {
  sent: number;
  skipped: number;
}

export interface DueWinbackStep {
  stepId: string;
  sequenceId: string;
  accountId: string;
  stepNumber: number;
  customerEmail: string;
  customerName: string | null;
  planName: string | null;
  amountCents: number | null;
  notificationsEnabled: boolean | null;
  liveSendsEnabled: boolean;
  attemptCount: number;
  senderName: string | null;
  replyToEmail: string | null;
  sendFrom: string | null;
  cancelReason: string | null;
  brandVoice: string | null;
  brandVoiceSamples: string | null;
  cachedSubject: string | null;
  cachedBodyHtml: string | null;
  /** The prompt states the delay between these. */
  scheduledAt: Date;
  sequenceCreatedAt: Date;
}

const earlierStep = alias(winBackSteps, "earlier_step");

async function queryDueWinbackSteps(
  db: Db,
  now: Date,
  limit: number = WINBACK_SEND_LIMIT,
): Promise<DueWinbackStep[]> {
  const rows = await db
    .select({
      stepId: winBackSteps.id,
      sequenceId: winBackSequences.id,
      accountId: winBackSequences.accountId,
      stepNumber: winBackSteps.stepNumber,
      customerEmail: winBackSequences.customerEmail,
      customerName: winBackSequences.customerName,
      planName: winBackSequences.planName,
      amountCents: winBackSequences.amountCents,
      cancelReason: winBackSequences.cancelReason,
      cachedSubject: winBackSteps.aiSubject,
      cachedBodyHtml: winBackSteps.aiBodyHtml,
      scheduledAt: winBackSteps.scheduledAt,
      sequenceCreatedAt: winBackSequences.createdAt,
      notificationsEnabled: accounts.winbackNotificationsEnabled,
      liveSendsEnabled: accounts.liveSendsEnabled,
      attemptCount: winBackSteps.attemptCount,
      brandVoice: primaryConnectionValue<string>(
        stripeConnections.brandVoice,
        winBackSequences.accountId,
      ),
      brandVoiceSamples: primaryConnectionValue<string>(
        stripeConnections.brandVoiceSamples,
        winBackSequences.accountId,
      ),
      senderName: senderNameOrAccountName(
        primaryConnectionValue<string>(stripeConnections.senderName, winBackSequences.accountId),
        accounts.name,
      ),
      sendFrom: primaryConnectionValue<string>(verifiedSender, winBackSequences.accountId),
      replyToEmail: primaryConnectionValue<string>(
        stripeConnections.replyToEmail,
        winBackSequences.accountId,
      ),
    })
    .from(winBackSteps)
    .innerJoin(winBackSequences, eq(winBackSequences.id, winBackSteps.winBackSequenceId))
    .innerJoin(accounts, eq(accounts.id, winBackSequences.accountId))
    .where(
      and(
        isNull(winBackSteps.executedAt),
        isNull(winBackSteps.result),
        isNull(winBackSteps.deletedAt),
        lte(winBackSteps.scheduledAt, now),
        or(isNull(winBackSteps.nextRetryAt), lte(winBackSteps.nextRetryAt, now)),
        eq(winBackSequences.status, WINBACK_STATUS.ACTIVE),
        accountProcessingEligibleCondition(),
        // One step per sequence per run, in order: after a pause every overdue step is due at once, and the customer
        // would get the whole sequence in one minute. Filtered here so held steps take none of the limit.
        notExists(
          db
            .select({ one: sql`1` })
            .from(earlierStep)
            .where(
              and(
                eq(earlierStep.winBackSequenceId, winBackSteps.winBackSequenceId),
                lt(earlierStep.stepNumber, winBackSteps.stepNumber),
                isNull(earlierStep.executedAt),
                isNull(earlierStep.deletedAt),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(winBackSteps.scheduledAt), asc(winBackSteps.stepNumber))
    .limit(limit);
  return rows.filter((r): r is DueWinbackStep => r.accountId !== null);
}

/** A step skipped for good. Skipping the last one closes the sequence, or it stays active with nothing left to send. */
async function skipStep(db: Db, step: DueWinbackStep, reason: string, now: Date): Promise<void> {
  await stampStep(db, step.stepId, `skipped_${reason}`, now);
  if (isLastWinbackStep(step.stepNumber)) await claimSequenceExhausted(db, step.sequenceId, now);
}

async function stampStep(db: Db, stepId: string, result: string, now: Date): Promise<void> {
  await db
    .update(winBackSteps)
    .set({ executedAt: now, result })
    .where(and(eq(winBackSteps.id, stepId), isNull(winBackSteps.executedAt)));
}

/** The send claim: whether this call took it. */
export async function claimStepSent(
  db: Db,
  stepId: string,
  now: Date,
  result: string = "email_sent_fallback",
): Promise<boolean> {
  await stampStep(db, stepId, result, now);
  const rows = await db
    .select({ executedAt: winBackSteps.executedAt })
    .from(winBackSteps)
    .where(eq(winBackSteps.id, stepId))
    .limit(1);
  return rows[0]?.executedAt?.getTime() === now.getTime();
}

/** An exhausted sequence stays resubscribable: step 3's button must outlive the flip its own send causes. */
async function claimSequenceExhausted(db: Db, sequenceId: string, now: Date): Promise<void> {
  await db
    .update(winBackSequences)
    .set({ status: WINBACK_STATUS.EXHAUSTED, resolvedAt: now })
    .where(
      and(eq(winBackSequences.id, sequenceId), eq(winBackSequences.status, WINBACK_STATUS.ACTIVE)),
    );
}

/** Checked before an email that sells the subscription again. A refusal ends the sequence; a failed read is retried a few times. */
async function mayStillOffer(env: Env, db: Db, step: DueWinbackStep, now: Date): Promise<boolean> {
  try {
    const target = await loadResubscribeTarget(env, step.sequenceId, step.accountId);
    const read = canReachConnection(target?.connection)
      ? await readWinbackOffer(
          await reachConnection(env, target.connection),
          target.stripeSubscriptionId,
        )
      : ({ ok: false, refusal: "no_connection" } as const);
    if (read.ok) return true;
    await stampStep(db, step.stepId, `skipped_${read.refusal}`, now);
    await db
      .update(winBackSequences)
      .set({ status: WINBACK_STATUS.RESOLVED, resolvedAt: now })
      .where(
        and(
          eq(winBackSequences.id, step.sequenceId),
          eq(winBackSequences.status, WINBACK_STATUS.ACTIVE),
        ),
      );
  } catch (err) {
    logEvent("winback_offer_read_failed", { step_id: step.stepId, error: err }, { level: "warn" });
    await db
      .update(winBackSteps)
      .set(
        afterTransientFailureWith(step.attemptCount, "Stripe could not be read", now, {
          maxAttempts: SEND_MAX_ATTEMPTS,
          terminalResult: "skipped_unconfirmed",
        }),
      )
      .where(and(eq(winBackSteps.id, step.stepId), isNull(winBackSteps.executedAt)));
  }
  return false;
}

export type WinbackCopy = {
  subject: string;
  result: "email_sent_ai" | "email_sent_fallback";
} & ({ bodyHtml: string; blocks?: never } | { blocks: Block[]; bodyHtml?: never });

export async function resolveWinbackCopy(
  env: Env,
  db: Db,
  step: DueWinbackStep,
  resubscribeUrl: string,
): Promise<WinbackCopy> {
  const template = (): WinbackCopy => {
    const blocks = buildWinbackEmail({
      stepNumber: step.stepNumber,
      customerName: step.customerName,
      planName: step.planName,
      senderName: step.senderName,
      resubscribeUrl,
    });
    if (!blocks.some((b) => b.type === "button" && b.url === resubscribeUrl)) {
      throw new Error("resubscribe link missing from the win-back template; not sending");
    }
    return {
      subject: winbackSubject({ stepNumber: step.stepNumber, planName: step.planName }),
      blocks,
      result: "email_sent_fallback",
    };
  };

  if (step.cachedSubject && step.cachedBodyHtml) {
    const carries = await storedCopyCarriesResubscribeLink(env, step.cachedBodyHtml, {
      baseUrl: appOrigin(env),
      mintedUrl: resubscribeUrl,
      sequenceId: step.sequenceId,
      stepNumber: step.stepNumber,
      accountId: step.accountId,
    });
    if (!carries) return template();
    return {
      subject: step.cachedSubject,
      bodyHtml: step.cachedBodyHtml,
      result: "email_sent_ai",
    };
  }

  if (!env.ANTHROPIC_API_KEY) return template();

  try {
    const generated = await generateWinbackEmail(
      env,
      {
        stepNumber: step.stepNumber,
        offsetHours: (step.scheduledAt.getTime() - step.sequenceCreatedAt.getTime()) / HOUR_MS,
        customerName: step.customerName || WINBACK_FALLBACKS.customerName,
        planName: step.planName || WINBACK_FALLBACKS.planName,
        cancelReason: step.cancelReason,
        brandVoice: step.brandVoice,
        voiceSamples: readVoiceSamples(step.brandVoiceSamples),
        senderName: step.senderName || WINBACK_FALLBACKS.senderName,
        resubscribeUrl,
      },
      {
        source: "winback_email",
        accountId: step.accountId,
        relatedId: step.stepId,
        outcomeFeature: "winback-email",
      },
    );
    if (!passesQualityGate(generated)) return template();
    if (!linksTo(generated.bodyHtml, resubscribeUrl)) return template();

    await db
      .update(winBackSteps)
      .set({ aiSubject: generated.subject, aiBodyHtml: generated.bodyHtml })
      .where(eq(winBackSteps.id, step.stepId));

    return { subject: generated.subject, bodyHtml: generated.bodyHtml, result: "email_sent_ai" };
  } catch (err) {
    console.error(`winback generation failed for step ${step.stepId}:`, errorMessage(err));
    return template();
  }
}

export async function runWinbackSends(env: Env, now: Date): Promise<WinbackSendResult> {
  const db = getDb(env);
  const result: WinbackSendResult = { sent: 0, skipped: 0 };
  const due = await queryDueWinbackSteps(db, now);
  if (due.length === 0) return result;
  // One read for all steps' send gates.
  const gates = await SendGates.read(
    env,
    due.map((step) => ({ to: step.customerEmail, accountId: step.accountId })),
  );

  for (const step of due) {
    // Skipped, not held: a switch turned on later never mails those who left while it was off. NULL is ON.
    if (step.notificationsEnabled === false || !step.liveSendsEnabled) {
      const off = step.liveSendsEnabled ? "notifications_disabled" : "recovery_off";
      await skipStep(db, step, off, now);
      result.skipped += 1;
      continue;
    }
    if (!(await mayStillOffer(env, db, step, now))) {
      result.skipped += 1;
      continue;
    }

    try {
      const token = await signCardUpdateToken(env, {
        winBackSequenceId: step.sequenceId,
        winBackStepNumber: step.stepNumber,
        accountId: step.accountId,
      });
      const resubscribeUrl = `${appOrigin(env)}/p/${token}`;
      const copy = await resolveWinbackCopy(env, db, step, resubscribeUrl);
      const outcome = await processEmailJob(
        env,
        {
          accountId: step.accountId,
          to: step.customerEmail,
          fromName: step.senderName,
          replyTo: step.replyToEmail,
          sendFrom: step.sendFrom,
          subject: copy.subject,
          ...(copy.blocks ? { blocks: copy.blocks } : { bodyHtml: copy.bodyHtml }),
          footerNote: recoveryFooterNote(step.senderName, now.getUTCFullYear()),
          template: WINBACK_TEMPLATE,
          // CUSTOMER audience: commercial mail on the merchant's behalf, so footer, unsubscribe and suppression apply.
          unsubscribeToken: await signUnsubscribeToken(env, {
            email: step.customerEmail,
            accountId: step.accountId,
          }),
          physicalAddress: BUSINESS_ADDRESS,
          idempotencyKey: `winback-step:${step.stepId}`,
          winBackStepId: step.stepId,
          cronRunId: null,
        },
        gates,
      );

      if (outcome.status === "suppressed") {
        await skipStep(db, step, "unsubscribed", now);
        result.skipped += 1;
        continue;
      }
      // A duplicate is an earlier run's claim (it may have sent), so stamp it, or it blocks the sequence. Blocked is a
      // sandbox account, which never mails.
      if (outcome.status === "blocked") {
        await skipStep(db, step, "sends_blocked", now);
        result.skipped += 1;
        continue;
      }
      // A failed send stays due.
      if (outcome.status !== "sent" && outcome.status !== "duplicate") {
        result.skipped += 1;
        continue;
      }

      const claimed = await claimStepSent(db, step.stepId, now, copy.result);
      if (!claimed) {
        result.skipped += 1;
        continue;
      }

      await recordOutcome(env, {
        accountId: step.accountId,
        product: "recovery",
        eventType: "winback_email_sent",
        outcome: "sent",
        eventData: {
          stepNumber: step.stepNumber,
          amountCents: step.amountCents,
        },
        idempotencyKey: `winback-email:${step.stepId}`,
        outcomeAt: now,
      });

      if (isLastWinbackStep(step.stepNumber)) {
        await claimSequenceExhausted(db, step.sequenceId, now);
      }
      result.sent += 1;
    } catch (err) {
      console.error(`winback send failed for step ${step.stepId}:`, errorMessage(err));
      result.skipped += 1;
    }
  }
  return result;
}

export function describeWinbackRun(result: WinbackSendResult): string {
  return `${result.sent} sent, ${result.skipped} skipped`;
}
