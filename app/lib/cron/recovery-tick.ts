import { and, eq } from "drizzle-orm";
import { inList } from "@dustinedwards/site-runtime/d1";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import { type Db, failedPayments, getDb } from "~/db";
import { FAILED_PAYMENT_STATUS_UNRECOVERED, RECOVERY_TICK_LIMIT } from "~/lib/constants";
import { executeEmailStep, type EmailStepContext } from "~/lib/engine/execute-step";
import { executeRetryStep, type RetryStepContext } from "~/lib/engine/retry-step";
import { stepAction } from "~/lib/engine/step-runner";
import { sendSequenceCompleteNotification } from "~/lib/recovery/sequence-complete-notification.server";
import { holdOneTimeEmail } from "./one-time-guard";
import { startWaitingOneTimeSequences } from "./one-time-waiting";
import type { CronJobResult } from "./run";
import {
  type DueStepRow,
  queryExhaustedSequences,
  buildExhaustedSequenceFlip,
  postponeHeldSequences,
  queryDueRecoverySteps,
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
  /** Steps skipped because their account stopped being eligible DURING this run (almost always the brake); apart from `skipped` and `failed`. */
  skippedIneligible: number;
  /** Retry steps held because Stripe has charges off on their connection. */
  heldChargesDisabled: number;
  failed: number;
  exhausted: number;
  backlog: boolean;
  /** The tick was disabled mid-run and stopped early. */
  halted: boolean;
}

/** How many failing step ids the run message names before it truncates; the count of the rest is always appended. */
export const FAILED_STEP_IDS_IN_MESSAGE = 5;

/** Injectable seams for runRecoveryTick. Defaults are the real query and executors. */
export interface RecoveryTickDeps {
  query: (env: Env, now: Date) => Promise<DueStepRow[]>;
  runRetry: (env: Env, ctx: RetryStepContext) => Promise<{ recovered: boolean }>;
  runEmail: (env: Env, ctx: EmailStepContext) => Promise<{ coveredStepIds?: readonly string[] }>;
  /** Whether this email step is not sent this tick. Default: the one-time payment check, which writes whenever it
   *  answers true, so a held step is never selected unchanged again. */
  holdEmail: (env: Env, row: DueStepRow, now: Date) => Promise<boolean>;
  /** Find and flip sequences that have run out. Default: the real sweep. */
  flipExhausted: (env: Env, now: Date) => Promise<ClaimedSequence[]>;
  /** Start the waiting one-time payments whose recipient is free. Default: the real sweep (one-time-waiting.ts). */
  startWaiting: (env: Env, now: Date) => Promise<number>;
  /** Keep sequences waiting on an unpaid Foxhound bill at their start. Default: the real sweep (due-steps.ts). */
  postponeHeld: (env: Env, now: Date) => Promise<void>;
  /** Record one failed attempt on a retry step with no usable connection; the terminal result once grace runs out, else null. */
  recordMissingToken: (
    env: Env,
    step: { stepId: string; attemptCount: number },
    now: Date,
  ) => Promise<string | null>;
  /** Re-read the enabled flag + account eligibility before each step. */
  checkGuards: (env: Env, accountId: string) => Promise<TickGuards>;
  /** The customer's lost or open dispute with the account, if any. */
  stoppingDispute: (
    env: Env,
    accountId: string,
    stripeCustomerId: string,
  ) => Promise<StoppingDispute | null>;
  /** Stamp the step terminal and record the suppression. */
  suppressRetry: (
    env: Env,
    row: Pick<DueStepRow, "stepId" | "stepType" | "accountId" | "attemptCount"> & {
      stripeCustomerId: string;
    },
    dispute: StoppingDispute,
    now: Date,
  ) => Promise<void>;
}

type GuardedRetryIo = Pick<RecoveryTickDeps, "runRetry" | "stoppingDispute" | "suppressRetry">;

const GUARDED_RETRY_IO: GuardedRetryIo = {
  runRetry: executeRetryStep,
  stoppingDispute: findStoppingDispute,
  suppressRetry: suppressRetryForDispute,
};

/**
 * One retry step through the per-step guards, used by the tick and by a new card's charge (new-card.ts) so the two
 * cannot drift apart. "no_connection" and "charges_off" leave the step pending for the caller; the rest is terminal.
 */
export async function runGuardedRetry(
  env: Env,
  row: DueStepRow,
  now: Date,
  io: GuardedRetryIo = GUARDED_RETRY_IO,
): Promise<"no_connection" | "charges_off" | "disputed" | { recovered: boolean }> {
  const off = recoveryOff(row);
  // Charges are off on this connection (account.updated): a charge would fail and burn the step. With the switch off
  // too it is ended instead, or turning the switch on later would charge an old invoice.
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

/** Flip every exhausted sequence to failed_unrecovered, AFTER the step loop so one whose last step just ran is caught this tick. */
export async function flipExhaustedSequences(env: Env, now: Date): Promise<ClaimedSequence[]> {
  const ids = await queryExhaustedSequences(env, RECOVERY_TICK_LIMIT);
  if (ids.length === 0) return [];
  const db = getDb(env);
  await db.batch([buildExhaustedSequenceFlip(db, ids, now)]);

  return readClaimedSequences(db, ids, now);
}

/** WHICH ids the flip actually took, not which it considered. */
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

/** Run one recovery tick: the earliest due step per payment through its executor, per-step failures isolated. */
export async function runRecoveryTick(
  env: Env,
  deps: Partial<RecoveryTickDeps> = {},
  /** The cron run stamped onto every email_sends row; null for a non-cron caller. */
  cronRunId: string | null = null,
): Promise<CronJobResult> {
  const query = deps.query ?? queryDueRecoverySteps;
  const runEmail = deps.runEmail ?? executeEmailStep;
  const holdEmail = deps.holdEmail ?? holdOneTimeEmail;
  const flipExhausted = deps.flipExhausted ?? flipExhaustedSequences;
  const startWaiting = deps.startWaiting ?? startWaitingOneTimeSequences;
  const postponeHeld = deps.postponeHeld ?? postponeHeldSequences;
  const recordMissingToken = deps.recordMissingToken ?? recordMissingTokenAttempt;
  const checkGuards = deps.checkGuards ?? checkTickGuards;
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
  // Kept so the run's message can NAME the steps that threw.
  const failedSteps: {
    stepId: string;
    failedPaymentId: string;
    stepType: string;
    errorClass: string;
    message: string;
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
      // The remaining steps stay untouched; the next enabled tick re-selects them.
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
        const result = await runGuardedRetry(env, row, now, retryIo);
        if (result === "charges_off") {
          tally.heldChargesDisabled += 1;
          continue;
        }
        if (result === "no_connection") {
          // No connected token: bounded grace, not pending forever and not killed outright (a brief reconnect keeps the retry).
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
      // Isolate: one step's failure never halts the sweep for the others.
      tally.failed += 1;
      failedSteps.push({
        stepId: row.stepId,
        failedPaymentId: row.failedPaymentId,
        stepType: row.stepType,
        errorClass: err instanceof Error ? err.constructor.name : typeof err,
        message: errorMessage(err),
      });
      console.error("recovery step failed:", JSON.stringify(failedSteps[failedSteps.length - 1]));
    }
  }

  // Isolated like a step failure but noted in the run message, not counted in `failed`.
  let sweepNote = "";
  if (tally.halted) {
    // Disabled mid-run means no further writes, so the sweep is skipped and reported.
    sweepNote = ", exhausted-sweep skipped (halted)";
  } else {
    try {
      const claimed = await flipExhausted(env, now);
      tally.exhausted = claimed.length;
      // After the terminal claim commits, for the sequences this tick claimed. Never throws: a mail failure must not unwind it.
      for (const sequence of claimed) {
        await sendSequenceCompleteNotification(env, sequence);
      }
    } catch (err) {
      sweepNote = ", exhausted-sweep FAILED";
      console.error("exhausted-sequence sweep failed:", errorMessage(err));
    }
    // After the exhausted sweep, so a sequence that ran out this tick frees its customer for the next payment now.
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
