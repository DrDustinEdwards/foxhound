import { and, eq } from "drizzle-orm";
import type { MoneyWriteBuilder } from "~/db/money-write";
import { accounts, type Db, failedPayments, recoverySteps } from "~/db";
import {
  accountProcessingEligibleCondition,
  recoveryOff,
  toEmailContext,
  toRetryContext,
} from "~/lib/cron/due-steps";
import type { EmailJobResult } from "~/lib/email/dispatch";
import { stepAction } from "~/lib/engine/step-runner";
import {
  CARD_UPDATE_TOKEN_MAX_AGE_MS,
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_CANCELLED,
} from "~/lib/constants";
import { executeMoneyWrite } from "~/lib/money/execute";
import { isUniqueConstraintError } from "~/lib/money/serializer";
import { getFailedPaymentDetail } from "./queries.server";
import { EMAIL_SKIPPED_SUPPRESSED, lastResendableEmailStep, nextPendingStep } from "./step-state";
import {
  buildSaveNoteBatch,
  resendRepeatToken,
  buildResendStepBatch,
  buildMarkRecoveredBatch,
  buildStopRecoveryBatch,
} from "./manual-action-batches.server";
import { type TriggerDeps, type ResendDeps } from "./manual-action-deps.server";
import { errorMessage, scrubText } from "@dustinedwards/site-runtime/log";

/** `note` is not one: it is a separate control. */
export const MANUAL_ACTION_INTENTS = ["trigger", "mark_recovered", "cancel", "resend"] as const;

export type ManualActionIntent = (typeof MANUAL_ACTION_INTENTS)[number];

export const NOTE_INTENT = "note";

export const MANUAL_INTENTS = [...MANUAL_ACTION_INTENTS, NOTE_INTENT] as const;

export type ManualIntent = (typeof MANUAL_INTENTS)[number];

/** Narrows an untrusted form value. */
export function parseManualIntent(raw: unknown): ManualIntent | null {
  return typeof raw === "string" && (MANUAL_INTENTS as readonly string[]).includes(raw)
    ? (raw as ManualIntent)
    : null;
}

export type ManualActionOutcome =
  | { ok: true; intent: "note" }
  | { ok: true; intent: "cancel" }
  | { ok: true; intent: "mark_recovered" }
  /** `result` is the STORED step result, `subject` the stored ai_subject. */
  | {
      ok: true;
      intent: "trigger";
      action: "retry" | "email";
      result: string;
      subject: string | null;
    }
  | { ok: false; reason: "unknown_intent" }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "not_active"; intent: ManualIntent }
  | { ok: false; reason: "no_pending_step" }
  /** The step the merchant was offered has run since; the next one is not what they pressed. */
  | { ok: false; reason: "step_changed" }
  | { ok: false; reason: "no_email_to_resend" }
  /** The stored email is older than its card-update link lasts. */
  | { ok: false; reason: "link_expired" }
  /** The retry ran no charge: the stored result says why. */
  | { ok: false; reason: "retry_skipped" }
  | { ok: false; reason: "unknown_step_type"; stepType: string }
  | { ok: false; reason: "processing_paused" }
  | { ok: true; intent: "resend"; subject: string }
  | { ok: false; reason: "customer_unsubscribed" }
  | { ok: false; reason: "live_sends_disabled" }
  | { ok: false; reason: "resend_failed"; detail: string | null }
  /** The mail went out and only the timeline row failed; a plain failure would contradict the customer's inbox. */
  | { ok: false; reason: "resend_logged_failed" }
  | { ok: false; reason: "send_retrying" }
  | { ok: false; reason: "step_failed"; result: string | null }
  | { ok: false; reason: "already_resolved"; intent: "cancel" | "mark_recovered" }
  | { ok: false; reason: "write_failed"; intent: ManualIntent };

/** Checked on the server. */
export const MANUAL_ACTION_REQUIRES_ACTIVE: Record<ManualIntent, boolean> = {
  trigger: true,
  mark_recovered: true,
  cancel: true,
  resend: true,
  note: false,
};

export type ManualActionCommit = (
  accountId: string,
  idempotencyKey: string,
  build: MoneyWriteBuilder,
) => Promise<{ applied: boolean }>;

/** The per-account money-write DO, injected so the dispatcher is testable without a Workers runtime. */
export function moneyWriteCommit(env: Env): ManualActionCommit {
  return (accountId, idempotencyKey, build) =>
    executeMoneyWrite(env, { accountId, idempotencyKey, build });
}

/**
 * Pass a `repeatToken` where collapsing would swallow a genuinely new request.
 */
export function manualActionIdempotencyKey(
  intent: ManualIntent,
  failedPaymentId: string,
  repeatToken?: string,
): string {
  const base = `manual:${intent}:${failedPaymentId}`;
  return repeatToken === undefined ? base : `${base}:${repeatToken}`;
}

export interface ManualActionRequest {
  db: Db;
  /** From the session, never the form. */
  accountId: string;
  failedPaymentId: string;
  /** Untrusted form value. */
  intent: unknown;
  /** Untrusted form value. */
  note?: unknown;
  /** Untrusted form value: the step the Trigger button, or a bulk row, named. */
  step?: unknown;
  /** Untrusted form value: the time the page was loaded, the Resend button's token, so one page's press mails once however often it is submitted. */
  token?: unknown;
  commit: ManualActionCommit;
  trigger: TriggerDeps;
  resend: ResendDeps;
  now?: Date;
}

/** Against the caller's own account. */
export async function dispatchManualAction(req: ManualActionRequest): Promise<ManualActionOutcome> {
  const intent = parseManualIntent(req.intent);
  if (!intent) return { ok: false, reason: "unknown_intent" };

  const detail = await getFailedPaymentDetail(req.db, req.accountId, req.failedPaymentId);
  if (!detail) return { ok: false, reason: "not_found" };

  if (
    MANUAL_ACTION_REQUIRES_ACTIVE[intent] &&
    detail.failedPayment.status !== FAILED_PAYMENT_STATUS_ACTIVE
  ) {
    return { ok: false, reason: "not_active", intent };
  }

  if (intent === "trigger") {
    // The same selector the button renders from, so the server fires the step the merchant was offered.
    const pending = nextPendingStep(detail.steps);
    if (pending === null) return { ok: false, reason: "no_pending_step" };
    if (req.step != null && req.step !== pending.id) return { ok: false, reason: "step_changed" };
    return triggerNextStep(req, pending.id, pending.stepType);
  }

  if (intent === "resend") {
    const last = lastResendableEmailStep(detail.steps);
    if (last === null) return { ok: false, reason: "no_email_to_resend" };
    // A resend's own row copies the body, so the link dates from the first row that carried it.
    const mintedAt = Math.min(
      ...detail.steps
        .filter((s) => s.executedAt !== null && s.aiBodyHtml === last.aiBodyHtml)
        .map((s) => s.executedAt!.getTime()),
    );
    if ((req.now ?? new Date()).getTime() - mintedAt > CARD_UPDATE_TOKEN_MAX_AGE_MS) {
      return { ok: false, reason: "link_expired" };
    }
    return resendLastEmail(req, last, detail.failedPayment.customerEmail);
  }

  if (intent === NOTE_INTENT) return saveNote(req);
  if (intent === "cancel") return stopRecovery(req);
  if (intent === "mark_recovered") {
    return markRecovered(req, detail.failedPayment.amountCents, detail.failedPayment.currency);
  }

  const exhaustive: never = intent;
  return exhaustive;
}

/**
 * The key is once per payment, so a double submit collapses; against the webhook recording the same recovery,
 * the shared outcomes key holds.
 */
async function markRecovered(
  req: ManualActionRequest,
  amountCents: number,
  currency: string,
): Promise<ManualActionOutcome> {
  const now = req.now ?? new Date();
  let applied: boolean;
  try {
    const result = await req.commit(
      req.accountId,
      manualActionIdempotencyKey("mark_recovered", req.failedPaymentId),
      (db) =>
        buildMarkRecoveredBatch(db, {
          accountId: req.accountId,
          failedPaymentId: req.failedPaymentId,
          amountCents,
          currency,
          now,
        }),
    );
    applied = result.applied;
  } catch (err) {
    // A replay is normally applied=false; a constraint error here only if it escapes the committer.
    if (isUniqueConstraintError(err)) {
      return { ok: false, reason: "already_resolved", intent: "mark_recovered" };
    }
    console.error("manual action mark_recovered: commit failed", scrubText(errorMessage(err)));
    return { ok: false, reason: "write_failed", intent: "mark_recovered" };
  }

  if (!applied) {
    // This request already landed, or the webhook recorded the recovery first.
    return { ok: false, reason: "already_resolved", intent: "mark_recovered" };
  }
  return { ok: true, intent: "mark_recovered" };
}

/** The page's load time in milliseconds, which is what the Resend button carries. */
const PAGE_TOKEN = /^\d{12,14}$/;

/** Through the same send path the engine uses. */
async function resendLastEmail(
  req: ManualActionRequest,
  step: { id: string; stepType: string; aiSubject: string | null; aiBodyHtml: string | null },
  customerEmail: string,
): Promise<ManualActionOutcome> {
  // The gate a triggered step passes: nothing is mailed for a paused, braked or canceled account.
  const [eligible] = await req.db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.id, req.accountId), accountProcessingEligibleCondition()))
    .limit(1);
  if (!eligible) return { ok: false, reason: "processing_paused" };

  const now = req.now ?? new Date();
  const subject = step.aiSubject ?? "";
  const bodyHtml = step.aiBodyHtml ?? "";

  let result: EmailJobResult;
  try {
    result = await req.resend.send({
      accountId: req.accountId,
      failedPaymentId: req.failedPaymentId,
      recoveryStepId: step.id,
      to: customerEmail,
      subject,
      bodyHtml,
      now,
      press: typeof req.token === "string" && PAGE_TOKEN.test(req.token) ? req.token : null,
    });
  } catch (err) {
    console.error("manual action resend: send failed", scrubText(errorMessage(err)));
    return { ok: false, reason: "resend_failed", detail: null };
  }

  // A suppressed recipient is a refusal. No mail left, so nothing goes on the timeline.
  if (result.status === "suppressed") {
    return { ok: false, reason: "customer_unsubscribed" };
  }
  if (result.status === "blocked") {
    return { ok: false, reason: "live_sends_disabled" };
  }
  // The same press submitted again: its first submit mailed and wrote the timeline row.
  if (result.status === "duplicate") return { ok: true, intent: "resend", subject };
  if (result.status !== "sent") {
    return { ok: false, reason: "resend_failed", detail: result.error };
  }

  try {
    await req.commit(
      req.accountId,
      manualActionIdempotencyKey(
        "resend",
        req.failedPaymentId,
        resendRepeatToken(result.providerMessageId, step.id, now),
      ),
      (db) =>
        buildResendStepBatch(db, {
          accountId: req.accountId,
          failedPaymentId: req.failedPaymentId,
          subject,
          bodyHtml,
          providerMessageId: result.providerMessageId,
          now,
        }),
    );
  } catch (err) {
    console.error(
      "manual action resend: timeline row failed after the send",
      scrubText(errorMessage(err)),
    );
    // The mail is already gone; do not report a failure the customer's inbox contradicts.
    return { ok: false, reason: "resend_logged_failed" };
  }

  return { ok: true, intent: "resend", subject };
}

/** Through the same executors and money-path rules as the cron. */
async function triggerNextStep(
  req: ManualActionRequest,
  stepId: string,
  stepType: string,
): Promise<ManualActionOutcome> {
  const action = stepAction(stepType);
  if (action === null) return { ok: false, reason: "unknown_step_type", stepType };

  const row = await req.trigger.loadStep(req.accountId, stepId);
  // Ownership and active payment already passed, so a missing row means the ACCOUNT is ineligible: brake, paused
  // or canceled.
  if (!row) return { ok: false, reason: "processing_paused" };
  if (action === "retry" ? recoveryOff(row) : !row.liveSendsEnabled)
    return { ok: false, reason: "live_sends_disabled" };

  try {
    if (action === "retry") {
      const ctx = toRetryContext(row);
      // No connected token: the charge is not attempted at all.
      if (!ctx) return { ok: false, reason: "step_failed", result: "retry_no_connection" };
      await req.trigger.runRetry(ctx);
    } else {
      await req.trigger.runEmail(toEmailContext(row));
    }
  } catch (err) {
    console.error("manual action trigger: executor failed", scrubText(errorMessage(err)));
    return { ok: false, reason: "step_failed", result: null };
  }

  // The stored row, not the executor's return: another run may have executed the step first.
  const [after] = await req.db
    .select({
      result: recoverySteps.result,
      aiSubject: recoverySteps.aiSubject,
    })
    .from(recoverySteps)
    .where(and(eq(recoverySteps.id, stepId), eq(recoverySteps.accountId, req.accountId)))
    .limit(1);

  const stored = after?.result ?? null;

  if (stored === EMAIL_SKIPPED_SUPPRESSED) return { ok: false, reason: "customer_unsubscribed" };

  if (stored === null) {
    // Left unexecuted and retryable; the next tick picks it up after the backoff.
    return { ok: false, reason: "send_retrying" };
  }
  if (stored === "retry_no_connection") {
    return { ok: false, reason: "step_failed", result: stored };
  }
  if (stored.startsWith("retry_skipped")) return { ok: false, reason: "retry_skipped" };
  if (stored.startsWith("email_sent") || stored.startsWith("retry_")) {
    return {
      ok: true,
      intent: "trigger",
      action,
      result: stored,
      subject: after?.aiSubject ?? null,
    };
  }
  return { ok: false, reason: "step_failed", result: stored };
}

async function saveNote(req: ManualActionRequest): Promise<ManualActionOutcome> {
  const note = typeof req.note === "string" ? req.note : "";
  // Keyed per submit: a key on the text would drop a note set back to wording it once had, and saving is idempotent.
  const key = manualActionIdempotencyKey(NOTE_INTENT, req.failedPaymentId, crypto.randomUUID());
  try {
    await req.commit(req.accountId, key, (db) =>
      buildSaveNoteBatch(db, {
        accountId: req.accountId,
        failedPaymentId: req.failedPaymentId,
        note,
      }),
    );
  } catch (err) {
    console.error("manual action note: commit failed", scrubText(errorMessage(err)));
    // Not surfaced: it would carry query shape to the browser.
    return { ok: false, reason: "write_failed", intent: NOTE_INTENT };
  }
  return { ok: true, intent: NOTE_INTENT };
}

async function stopRecovery(req: ManualActionRequest): Promise<ManualActionOutcome> {
  const now = req.now ?? new Date();
  try {
    await req.commit(
      req.accountId,
      manualActionIdempotencyKey("cancel", req.failedPaymentId),
      (db) =>
        buildStopRecoveryBatch(db, {
          accountId: req.accountId,
          failedPaymentId: req.failedPaymentId,
          now,
        }),
    );
  } catch (err) {
    console.error("manual action cancel: commit failed", scrubText(errorMessage(err)));
    return { ok: false, reason: "write_failed", intent: "cancel" };
  }

  // The commit result says the KEY was newly applied, not that the claim took a row, so read the status back.
  const [after] = await req.db
    .select({ status: failedPayments.status })
    .from(failedPayments)
    .where(
      and(eq(failedPayments.id, req.failedPaymentId), eq(failedPayments.accountId, req.accountId)),
    )
    .limit(1);

  if (after?.status !== FAILED_PAYMENT_STATUS_CANCELLED) {
    return { ok: false, reason: "already_resolved", intent: "cancel" };
  }
  return { ok: true, intent: "cancel" };
}
