// Injected IO for the manual Trigger and Resend actions, so tests drive the dispatcher with fakes.

import { and, eq } from "drizzle-orm";
import { BUSINESS_ADDRESS } from "@dustinedwards/site-runtime/business";
import { accounts, type Db, failedPayments, getDb, recoverySteps, stripeConnections } from "~/db";
import { senderNameOrAccountName, verifiedSender } from "~/lib/stripe/connections.server";
import { queryRunnableStep, type DueStepRow } from "~/lib/cron/due-steps";
import { checkTickGuards } from "~/lib/cron/tick-guards";
import { loadOwedAlsoDue } from "~/lib/cron/email-guard";
import {
  executeEmailStep,
  type EmailStepContext,
  type EmailStepResult,
} from "~/lib/engine/execute-step";
import {
  executeRetryStep,
  type RetryStepContext,
  type RetryStepResult,
} from "~/lib/engine/retry-step";
import { processEmailJob, type EmailJobResult } from "~/lib/email/dispatch";
import { footerSenderName } from "~/lib/email/templates";
import type { EmailJob } from "~/lib/email/types";
import { signUnsubscribeToken } from "~/lib/email/unsubscribe-token";
import { TEMPLATE_LABEL_RESEND } from "./manual-action-batches.server";

export interface TriggerDeps {
  loadStep: (accountId: string, stepId: string) => Promise<DueStepRow | null>;
  runRetry: (ctx: RetryStepContext) => Promise<RetryStepResult>;
  runEmail: (ctx: EmailStepContext) => Promise<EmailStepResult>;
}

export interface ResendSendInput {
  accountId: string;
  failedPaymentId: string;
  recoveryStepId: string;
  to: string;
  subject: string;
  bodyHtml: string;
  now: Date;
  /** The page's token for this press, or null (a bulk action): then each submit is its own send. */
  press: string | null;
}

export interface ResendDeps {
  send: (input: ResendSendInput) => Promise<EmailJobResult>;
}

/**
 * From-name and Reply-To of the connection the step's payment came through, as the engine reads them. Scoped to
 * the account, so a step id never reads another merchant's connection.
 */
async function resendSender(
  env: Env,
  accountId: string,
  stepId: string,
): Promise<{ senderName: string | null; replyTo: string | null; sendFrom: string | null }> {
  const rows = await getDb(env)
    .select({
      senderName: senderNameOrAccountName(stripeConnections.senderName, accounts.name),
      replyTo: stripeConnections.replyToEmail,
      sendFrom: verifiedSender,
    })
    .from(recoverySteps)
    .innerJoin(failedPayments, eq(failedPayments.id, recoverySteps.failedPaymentId))
    .innerJoin(accounts, eq(accounts.id, recoverySteps.accountId))
    .innerJoin(stripeConnections, eq(stripeConnections.id, failedPayments.stripeConnectionId))
    .where(and(eq(recoverySteps.id, stepId), eq(recoverySteps.accountId, accountId)))
    .limit(1);
  return rows[0] ?? { senderName: null, replyTo: null, sendFrom: null };
}

export function resendFooterNote(senderName: string | null | undefined, year: number): string {
  return `\u00a9 ${year} ${footerSenderName(senderName)}`;
}

/** processEmailJob: suppression gate, live-send flag, send and email_sends log, in that order. */
export function resendDepsFor(env: Env): ResendDeps {
  return {
    send: async (input) => {
      const unsubscribeToken = await signUnsubscribeToken(env, {
        email: input.to,
        accountId: input.accountId,
      });
      const sender = await resendSender(env, input.accountId, input.recoveryStepId);
      const job: EmailJob = {
        accountId: input.accountId,
        recoveryStepId: input.recoveryStepId,
        to: input.to,
        fromName: sender.senderName,
        replyTo: sender.replyTo,
        sendFrom: sender.sendFrom,
        subject: input.subject,
        bodyHtml: input.bodyHtml,
        template: TEMPLATE_LABEL_RESEND,
        unsubscribeToken,
        physicalAddress: BUSINESS_ADDRESS,
        footerNote: resendFooterNote(sender.senderName, input.now.getUTCFullYear()),
        // Keyed on the payment, not the step: the first submit's own timeline row is the newest email by the second.
        idempotencyKey: input.press
          ? `resend:${input.failedPaymentId}:${input.press}`
          : `resend:${input.recoveryStepId}:${input.now.getTime()}`,
      };
      return processEmailJob(env, job);
    },
  };
}

export function triggerDepsFor(env: Env, db: Db): TriggerDeps {
  return {
    // The admin's stop of the recovery loop stops a merchant's press too.
    loadStep: async (accountId, stepId) =>
      (await checkTickGuards(env, accountId)).tickEnabled
        ? queryRunnableStep(db, accountId, stepId)
        : null,
    runRetry: (ctx) => executeRetryStep(env, ctx),
    runEmail: (ctx) => executeEmailStep(env, ctx, { alsoDue: loadOwedAlsoDue }),
  };
}
