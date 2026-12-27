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

/** Re-checked before EACH step. */
export interface TickGuards {
  /** A missing cron_config row means enabled. */
  tickEnabled: boolean;
  accountEligible: boolean;
}

/** One db.batch, so one subrequest per step. The account condition is the selection query's, so they cannot disagree. */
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

  // Fail CLOSED: the caller treats a throw as a halt.
  const [cfgRows, acctRows] = results as [unknown, unknown];
  if (!Array.isArray(cfgRows) || !Array.isArray(acctRows)) {
    throw new Error("checkTickGuards: unexpected batch result shape");
  }
  const cfg = cfgRows[0] as { enabled?: unknown } | undefined;
  if (cfg !== undefined && typeof cfg.enabled !== "boolean") {
    throw new Error("checkTickGuards: cron_config.enabled is not a boolean");
  }

  return {
    tickEnabled: cfg === undefined ? true : (cfg.enabled as boolean),
    accountEligible: acctRows.length > 0,
  };
}

/** The connection is gone or was never stored: no token to charge with. */
export const RETRY_RESULT_NO_CONNECTION = "retry_no_connection";

/** Backoff until RETRY_TOKEN_MAX_ATTEMPTS, then terminal: an unwritten step would be re-selected forever. */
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

export type StoppingDispute = "lost" | "open";
const DISPUTE_STOP_RESULT = {
  lost: "retry_skipped_dispute_lost",
  open: "retry_skipped_dispute_open",
} as const satisfies Record<StoppingDispute, RetryResult>;

/** Neither stops a retry. */
const SETTLED_DISPUTE_STATES: DisputeState[] = ["resolved_won", "inquiry_closed"];

/**
 * Lost or still open (an inquiry counts): charging during a dispute invites another. Read from disputes, not a
 * customer_context flag, which the Intelligence sync would drop.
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
