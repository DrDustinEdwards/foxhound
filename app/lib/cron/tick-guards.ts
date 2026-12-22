import { and, eq, notInArray } from "drizzle-orm";
import { accounts, cronConfig, disputes, getDb } from "~/db";
import {
  type DisputeState,
  RECOVERY_TICK_CRON_NAME,
  RETRY_TOKEN_MAX_ATTEMPTS,
} from "~/lib/constants";
import { recordOutcome } from "~/lib/engine/outcomes";
import { buildRetryAttemptPatch } from "~/lib/engine/retry-step";
import { afterTransientFailureWith, type RetryResult } from "~/lib/recovery/step-state";
import { errorMessage } from "@dustinedwards/site-runtime/log";

import { accountProcessingEligibleCondition, type DueStepRow } from "./due-steps";

/** What the loop re-checks before EACH step. */
export interface TickGuards {
  /** recovery-tick's cron_config flag. A missing row means enabled. */
  tickEnabled: boolean;
  /** Whether this step's account is STILL processing-eligible right now. */
  accountEligible: boolean;
}

/**
 * Re-read both gates as of this instant, in ONE db.batch (a batch is a single
 * round trip, so this costs one subrequest per step rather than two).
 *
 * The account predicate is the SAME accountProcessingEligibleCondition the
 * selection query uses, re-evaluated, so the two can never disagree about what
 * eligible means.
 */
export async function checkTickGuards(env: Env, accountId: string): Promise<TickGuards> {
  const db = getDb(env);
  const results = await db.batch([
    db
      .select({ enabled: cronConfig.enabled })
      .from(cronConfig)
      .where(eq(cronConfig.cronName, RECOVERY_TICK_CRON_NAME))
      .limit(1),
    db
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.id, accountId), accountProcessingEligibleCondition()))
      .limit(1),
  ]);

  // Both halves fail CLOSED: an unexpected shape throws, which the caller
  // treats as a halt.
  const [cfgRows, acctRows] = results as [unknown, unknown];
  if (!Array.isArray(cfgRows) || !Array.isArray(acctRows)) {
    throw new Error("checkTickGuards: unexpected batch result shape");
  }
  const cfg = cfgRows[0] as { enabled?: unknown } | undefined;
  if (cfg !== undefined && typeof cfg.enabled !== "boolean") {
    throw new Error("checkTickGuards: cron_config.enabled is not a boolean");
  }

  return {
    // Absent row means enabled; a present row must say so explicitly.
    tickEnabled: cfg === undefined ? true : (cfg.enabled as boolean),
    accountEligible: acctRows.length > 0,
  };
}

/**
 * The terminal result stamped on a retry step that can never run: the account's
 * connection is gone or was never stored, so there is no token to charge with.
 */
export const RETRY_RESULT_NO_CONNECTION = "retry_no_connection";

/**
 * Record one failed attempt to run a retry step that has no usable connected
 * token, with BOUNDED GRACE: reschedule with backoff until
 * RETRY_TOKEN_MAX_ATTEMPTS, then stamp terminal. A step left unwritten would be
 * re-selected every tick forever, and its sequence could never exhaust.
 */
export async function recordMissingTokenAttempt(
  env: Env,
  step: { stepId: string; attemptCount: number },
  now: Date,
): Promise<string | null> {
  const patch = afterTransientFailureWith(step.attemptCount, "no connected stripe token", now, {
    maxAttempts: RETRY_TOKEN_MAX_ATTEMPTS,
    terminalResult: RETRY_RESULT_NO_CONNECTION,
  });
  const db = getDb(env);
  await db.batch([buildRetryAttemptPatch(db, step.stepId, patch)]);
  return patch.result;
}

/** How a dispute stops a retry, and the terminal result each leaves on the step. */
export type StoppingDispute = "lost" | "open";
const DISPUTE_STOP_RESULT = {
  lost: "retry_skipped_dispute_lost",
  open: "retry_skipped_dispute_open",
} as const satisfies Record<StoppingDispute, RetryResult>;

/** A dispute with nothing more to come: won, or an inquiry the bank closed. Neither stops a retry. */
const SETTLED_DISPUTE_STATES: DisputeState[] = ["resolved_won", "inquiry_closed"];

/**
 * Whether this customer has a dispute with this account that the merchant lost, or one still open (an inquiry counts):
 * charging a customer while their bank is asking about a charge invites another dispute. Read from the disputes table,
 * not a customer_context flag, because the Intelligence sync rebuilds that row and would drop a flag it does not own.
 */
export async function findStoppingDispute(
  env: Env,
  accountId: string,
  stripeCustomerId: string,
): Promise<StoppingDispute | null> {
  try {
    const rows = await getDb(env)
      .selectDistinct({ state: disputes.state })
      .from(disputes)
      .where(
        and(
          eq(disputes.accountId, accountId),
          eq(disputes.stripeCustomerId, stripeCustomerId),
          notInArray(disputes.state, SETTLED_DISPUTE_STATES),
        ),
      );
    if (rows.length === 0) return null;
    return rows.some((r) => r.state === "resolved_lost") ? "lost" : "open";
  } catch (err) {
    console.error("dispute check failed, retry proceeds:", errorMessage(err));
    return null;
  }
}

export async function suppressRetryForDispute(
  env: Env,
  row: Pick<DueStepRow, "stepId" | "stepType" | "accountId" | "attemptCount"> & {
    stripeCustomerId: string;
  },
  dispute: StoppingDispute,
  now: Date,
): Promise<void> {
  const db = getDb(env);
  await db.batch([
    buildRetryAttemptPatch(db, row.stepId, {
      attemptCount: row.attemptCount,
      lastAttemptError: null,
      nextRetryAt: null,
      executedAt: now,
      result: DISPUTE_STOP_RESULT[dispute],
    }),
  ]);
  await recordOutcome(env, {
    accountId: row.accountId,
    product: "recovery",
    eventType: "recovery_retry_suppressed",
    eventData: {
      step_id: row.stepId,
      step_type: row.stepType,
      stripe_customer_id: row.stripeCustomerId,
      reason: `dispute_${dispute}`,
    },
    outcome: "suppressed",
    outcomeAt: now,
    idempotencyKey: `recovery_retry_suppressed_${row.stepId}`,
  });
}
