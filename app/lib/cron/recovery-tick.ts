import { and, eq, isNull } from "drizzle-orm";
import { inList } from "@dustinedwards/site-runtime/d1";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import { type Db, failedPayments, getDb, recoverySteps } from "~/db";
import {
  CHARGES_OFF_RECHECK_MS,
  FAILED_PAYMENT_STATUS_UNRECOVERED,
  RECOVERY_TICK_LIMIT,
} from "~/lib/constants";
import { executeEmailStep, type EmailStepContext } from "~/lib/engine/execute-step";
import { executeRetryStep, type RetryStepContext } from "~/lib/engine/retry-step";
import { stepAction } from "~/lib/engine/step-runner";
import { sendSequenceCompleteNotification } from "~/lib/recovery/sequence-complete-notification.server";
import { holdUnowedEmail, loadOwedAlsoDue } from "./email-guard";
import { startWaitingOneTimeSequences } from "./one-time-waiting";
import type { CronJobResult } from "./run";
import {
  type DueStepRow,
  queryExhaustedSequences,
  buildExhaustedSequenceFlip,
  postponeHeldSequences,
  queryDueRecoverySteps,
  queryRunnableStep,
  stepDueCondition,
  chooseStepsPerPayment,
  recoveryOff,
  toRetryContext,
  toEmailContext,
} from "./due-steps";
import {
  checkTickGuards,
  findStoppingDispute,
  recordMissingTokenAttempt,
  type StoppingDispute,
  suppressRetryForDispute,
  type TickGuards,
} from "./tick-guards";

interface TickTally {
  due: number;
  chosen: number;
  retries: number;
  emails: number;
  recovered: number;
  skipped: number;
  /** Account stopped being eligible during this run (almost always the brake). */
  skippedIneligible: number;
  heldChargesDisabled: number;
  failed: number;
  exhausted: number;
  backlog: boolean;
  halted: boolean;
}

/** Failing step ids named in the run message before truncating. */
export const FAILED_STEP_IDS_IN_MESSAGE = 5;

/** Injectable seams; defaults are the real ones. */
export interface RecoveryTickDeps {
  query: (env: Env, now: Date) => Promise<DueStepRow[]>;
  /** A due row as it is now, or null once it is no longer due. Default: a caller's own `query` rows stand. */
  current: (env: Env, row: DueStepRow, now: Date) => Promise<DueStepRow | null>;
  runRetry: (env: Env, ctx: RetryStepContext) => Promise<{ recovered: boolean }>;
  runEmail: (env: Env, ctx: EmailStepContext) => Promise<{ coveredStepIds?: readonly string[] }>;
  /** Default: the pre-email Stripe check, which writes whenever it answers true. */
  holdEmail: (env: Env, row: DueStepRow, now: Date) => Promise<boolean>;
  /** Flip sequences that have run out. */
  flipExhausted: (env: Env, now: Date) => Promise<ClaimedSequence[]>;
  /** Start waiting one-time payments whose recipient is free. */
  startWaiting: (env: Env, now: Date) => Promise<number>;
  /** Keep sequences held by an unpaid Foxhound bill at their start. */
  postponeHeld: (env: Env, now: Date) => Promise<void>;
  /** One failed attempt on a retry step with no connection; the terminal result once grace runs out, else null. */
  recordMissingToken: (
    env: Env,
    step: { stepId: string; attemptCount: number },
    now: Date,
  ) => Promise<string | null>;
  checkGuards: (env: Env, accountId: string) => Promise<TickGuards>;
  /** Put a retry held by charges being off back an hour. */
  holdChargesOff: (env: Env, stepId: string, now: Date) => Promise<void>;
  stoppingDispute: (
    env: Env,
    accountId: string,
    stripeCustomerId: string,
  ) => Promise<StoppingDispute | null>;
  suppressRetry: (
    env: Env,
    row: Pick<DueStepRow, "stepId" | "stepType" | "accountId" | "attemptCount"> & {
      stripeCustomerId: string;
    },
    dispute: StoppingDispute,
    now: Date,
  ) => Promise<void>;
}

/** Or one merchant's held retries stay due and fill every tick's limit. */
async function postponeChargesOffRetry(env: Env, stepId: string, now: Date): Promise<void> {
  await getDb(env)
    .update(recoverySteps)
    .set({ nextRetryAt: new Date(now.getTime() + CHARGES_OFF_RECHECK_MS) })
    .where(and(eq(recoverySteps.id, stepId), isNull(recoverySteps.executedAt)));
}

type GuardedRetryIo = Pick<RecoveryTickDeps, "runRetry" | "stoppingDispute" | "suppressRetry">;

const GUARDED_RETRY_IO: GuardedRetryIo = {
  runRetry: executeRetryStep,
  stoppingDispute: findStoppingDispute,
  suppressRetry: suppressRetryForDispute,
};

/**
 * Shared by the tick and a new card's charge (new-card.ts) so they cannot drift. "no_connection" and "charges_off"
 * leave the step pending; the rest is terminal.
 */
export async function runGuardedRetry(
  env: Env,
  row: DueStepRow,
  now: Date,
  io: GuardedRetryIo = GUARDED_RETRY_IO,
): Promise<"no_connection" | "charges_off" | "disputed" | { recovered: boolean }> {
  const off = recoveryOff(row);
  // Charges are off on this connection: a charge would burn the step. With the switch off too it is ended instead, or
  // turning it on later would charge an old invoice.
  if (row.chargesEnabled === false && !off) return "charges_off";
  const ctx = toRetryContext(row);
  if (!ctx) return "no_connection";
  const customerId = row.stripeCustomerId;
  const dispute =
    customerId && !off ? await io.stoppingDispute(env, row.accountId, customerId) : null;
  if (customerId && dispute) {
    await io.suppressRetry(env, { ...row, stripeCustomerId: customerId }, dispute, now);
    return "disputed";
  }
  return io.runRetry(env, ctx);
}

export interface ClaimedSequence {
  failedPaymentId: string;
  accountId: string;
}

/** Runs AFTER the step loop, so a sequence whose last step just ran is caught this tick. */
export async function flipExhaustedSequences(env: Env, now: Date): Promise<ClaimedSequence[]> {
  const ids = await queryExhaustedSequences(env, RECOVERY_TICK_LIMIT);
  if (ids.length === 0) return [];
  const db = getDb(env);
  await db.batch([buildExhaustedSequenceFlip(db, ids, now)]);

  return readClaimedSequences(db, ids, now);
}

/** The ids the flip actually took. */
function readClaimedSequences(db: Db, ids: string[], now: Date): Promise<ClaimedSequence[]> {
  return db
    .select({ failedPaymentId: failedPayments.id, accountId: failedPayments.accountId })
    .from(failedPayments)
    .where(
      and(
        inList(failedPayments.id, ids),
        eq(failedPayments.status, FAILED_PAYMENT_STATUS_UNRECOVERED),
        eq(failedPayments.resolvedAt, now),
      ),
    );
}

/** The earliest due step per payment, failures isolated per step. */
export async function runRecoveryTick(
  env: Env,
  deps: Partial<RecoveryTickDeps> = {},
  /** Stamped onto email_sends; null for a non-cron caller. */
  cronRunId: string | null = null,
): Promise<CronJobResult> {
  const query = deps.query ?? queryDueRecoverySteps;
  const current =
    deps.current ??
    (deps.query
      ? async (_env: Env, row: DueStepRow) => row
      : (e: Env, row: DueStepRow, at: Date) =>
          queryRunnableStep(getDb(e), row.accountId, row.stepId, stepDueCondition(at)));
  const runEmail =
    deps.runEmail ??
    ((e: Env, ctx: EmailStepContext) => executeEmailStep(e, ctx, { alsoDue: loadOwedAlsoDue }));
  const holdEmail = deps.holdEmail ?? holdUnowedEmail;
  const flipExhausted = deps.flipExhausted ?? flipExhaustedSequences;
  const startWaiting = deps.startWaiting ?? startWaitingOneTimeSequences;
  const postponeHeld = deps.postponeHeld ?? postponeHeldSequences;
  const recordMissingToken = deps.recordMissingToken ?? recordMissingTokenAttempt;
  const checkGuards = deps.checkGuards ?? checkTickGuards;
  const holdChargesOff = deps.holdChargesOff ?? postponeChargesOffRetry;
  const retryIo = { ...GUARDED_RETRY_IO, ...deps };

  const now = new Date();
  const due = await query(env, now);
  // Retries first, so an email lists only what is still owed after them.
  const picked = chooseStepsPerPayment(due);
  const isRetry = (row: DueStepRow) => stepAction(row.stepType) === "retry";
  const chosen = [...picked.filter(isRetry), ...picked.filter((row) => !isRetry(row))];
  const tally: TickTally = {
    due: due.length,
    chosen: chosen.length,
    retries: 0,
    emails: 0,
    recovered: 0,
    skipped: 0,
    skippedIneligible: 0,
    heldChargesDisabled: 0,
    failed: 0,
    exhausted: 0,
    backlog: due.length >= RECOVERY_TICK_LIMIT,
    halted: false,
  };
  // So the run message can name the steps that threw.
  const failedSteps: {
    stepId: string;
    failedPaymentId: string;
    stepType: string;
    errorClass: string;
  }[] = [];

  // Emails this run did not send because an earlier one carried their payment (due-together.ts).
  const covered = new Set<string>();

  for (const row of chosen) {
    if (covered.has(row.stepId)) {
      tally.skipped += 1;
      continue;
    }
    // Per step, so the brake or a disabled tick stops this run.
    const guards = await checkGuards(env, row.accountId);
    if (!guards.tickEnabled) {
      // The next enabled tick re-selects the rest.
      tally.halted = true;
      break;
    }
    if (!guards.accountEligible) {
      tally.skippedIneligible += 1;
      continue;
    }

    const action = stepAction(row.stepType);
    try {
      if (action === "retry") {
        // The run's rows are minutes old by its last step: a payment since paid, stopped, or given a new card
        // is charged as it stands now, or not at all.
        const fresh = await current(env, row, now);
        if (!fresh) {
          tally.skipped += 1;
          continue;
        }
        const result = await runGuardedRetry(env, fresh, now, retryIo);
        if (result === "charges_off") {
          await holdChargesOff(env, row.stepId, now);
          tally.heldChargesDisabled += 1;
          continue;
        }
        if (result === "no_connection") {
          // Bounded grace, so a brief reconnect keeps the retry.
          await recordMissingToken(
            env,
            { stepId: row.stepId, attemptCount: row.attemptCount },
            now,
          );
          tally.skipped += 1;
          continue;
        }
        if (result === "disputed") {
          tally.skipped += 1;
          continue;
        }
        tally.retries += 1;
        if (result.recovered) tally.recovered += 1;
      } else if (action === "email") {
        if (await holdEmail(env, row, now)) {
          tally.skipped += 1;
          continue;
        }
        const sent = await runEmail(env, { ...toEmailContext(row), cronRunId });
        for (const stepId of sent.coveredStepIds ?? []) covered.add(stepId);
        tally.emails += 1;
      } else {
        tally.skipped += 1; // unknown step type (e.g. the card_update signal row)
      }
    } catch (err) {
      // One step's failure never halts the others.
      tally.failed += 1;
      failedSteps.push({
        stepId: row.stepId,
        failedPaymentId: row.failedPaymentId,
        stepType: row.stepType,
        errorClass: err instanceof Error ? err.constructor.name : typeof err,
      });
      // logEvent cuts email addresses and query parameters from the message.
      logEvent(
        "recovery_step_failed",
        { ...failedSteps[failedSteps.length - 1], error: errorMessage(err) },
        { level: "error" },
      );
    }
  }

  // Sweep failures are noted in the message, not counted in `failed`.
  let sweepNote = "";
  if (tally.halted) {
    // Disabled mid-run means no further writes.
    sweepNote = ", exhausted-sweep skipped (halted)";
  } else {
    try {
      const claimed = await flipExhausted(env, now);
      tally.exhausted = claimed.length;
      // After the claim commits. Never throws: a mail failure must not unwind it.
      for (const sequence of claimed) {
        await sendSequenceCompleteNotification(env, sequence);
      }
    } catch (err) {
      sweepNote = ", exhausted-sweep FAILED";
      console.error("exhausted-sequence sweep failed:", errorMessage(err));
    }
    // After the exhausted sweep, which may have just freed a customer.
    try {
      const started = await startWaiting(env, now);
      if (started > 0) sweepNote += `, ${started} waiting started`;
    } catch (err) {
      sweepNote += ", waiting-start FAILED";
      logEvent("waiting_one_time_start_failed", { error: errorMessage(err) }, { level: "error" });
    }
    try {
      await postponeHeld(env, now);
    } catch (err) {
      sweepNote += ", held-postpone FAILED";
      logEvent("held_postpone_failed", { error: errorMessage(err) }, { level: "error" });
    }
  }

  const executed = tally.retries + tally.emails;
  const failedNote = failedSteps.length
    ? `, failed: ${failedSteps
        .slice(0, FAILED_STEP_IDS_IN_MESSAGE)
        .map((f) => `${f.stepId}(${f.errorClass})`)
        .join(" ")}${
        failedSteps.length > FAILED_STEP_IDS_IN_MESSAGE
          ? ` +${failedSteps.length - FAILED_STEP_IDS_IN_MESSAGE} more`
          : ""
      }`
    : "";
  const backlogNote = tally.backlog ? ", BACKLOG (tick hit RECOVERY_TICK_LIMIT)" : "";
  const haltedNote = tally.halted ? ", HALTED (tick disabled mid-run)" : "";
  const pausedNote =
    tally.skippedIneligible > 0
      ? `, ${tally.skippedIneligible} skipped (account paused mid-run)`
      : "";
  const heldNote =
    tally.heldChargesDisabled > 0
      ? `, ${tally.heldChargesDisabled} retries held (Stripe charges off)`
      : "";
  return {
    rowsProcessed: executed,
    message:
      `${tally.due} due, ${tally.chosen} payments, ${tally.retries} retries ` +
      `(${tally.recovered} recovered), ${tally.emails} emails, ` +
      `${tally.skipped} skipped, ${tally.failed} failed, ` +
      `${tally.exhausted} exhausted${pausedNote}${heldNote}${failedNote}${sweepNote}${backlogNote}${haltedNote}`,
  };
}
