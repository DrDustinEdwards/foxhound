import { cronLockOf } from "~/lib/bindings.server";
import { errorMessage } from "@dustinedwards/site-runtime/log";
import {
  runJobs,
  type CronHistory,
  type CronJob as SiteCronJob,
} from "@dustinedwards/site-runtime/cron";
import { withLease } from "@dustinedwards/site-runtime/cron-lock";
import { eq } from "drizzle-orm";

import { cronConfig, cronRuns, getDb } from "~/db";
import { cronRunId } from "~/lib/admin/crons";
import { CRON_LOCK_LEASE_MS, RETENTION_CRON_LOG_DAYS } from "~/lib/constants";

import { alertCronFailure, SCHEDULE_PERIOD_MS } from "./alerts.server";
import { isCronEnabled, isDueByInterval } from "./gating";
import type { CronJob } from "./registry";

// The cron runner: every scheduled job goes through site-runtime's runJobs, which records it in cron_runs (read by
// /health) and cron_run_log (read by the admin Crons page and the alerts), behind three gates in order: config-enabled,
// min-interval, the per-cron Durable Object lock.

export interface CronJobResult {
  rowsProcessed: number;
  message?: string;
}
/** What a handler learns about its run: its id, so email_sends and audit_digest_runs rows can name it. */
interface CronRunContext {
  runId: string;
}
export type CronHandler = (env: Env, ctx?: CronRunContext) => Promise<CronJobResult>;

/** Steps in turn, none skipped by a failure; then it throws, failed steps first (cron_run_log keeps 500 characters). */
export function cronSteps(steps: { name: string; handler: CronHandler }[]): CronHandler {
  return async (env, ctx) => {
    const done: string[] = [];
    const failed: string[] = [];
    let rowsProcessed = 0;
    for (const step of steps) {
      try {
        const result = await step.handler(env, ctx);
        rowsProcessed += result.rowsProcessed;
        done.push(`${step.name}: ${reasonOf(result)}`);
      } catch (err) {
        failed.push(`${step.name} failed: ${errorMessage(err)}`);
      }
    }
    if (failed.length > 0)
      throw new Error(
        `${failed.length} of ${steps.length} steps failed: ${[...failed, ...done].join("; ")}`,
      );
    return { rowsProcessed, message: done.join("; ") };
  };
}

/** cron_run_log's bounds: a job keeps its newest 1,500 runs (over a day of minutes for the every-minute job) and none older than RETENTION_CRON_LOG_DAYS. runJobs prunes as it writes. */
export const CRON_HISTORY: CronHistory = { keep: 1500, retentionDays: RETENTION_CRON_LOG_DAYS };

/** How often a job's trigger fires, in minutes; cron_runs and /health's cronCheck judge it by this. */
export function cronEveryMinutes(schedule: string): number {
  return SCHEDULE_PERIOD_MS[schedule]! / 60_000;
}

/** Past this a run is recorded failed ("timed out"): its own period, at most ten minutes, because Cloudflare stops a Cron Trigger at fifteen and the daily 03:00 jobs share one invocation. */
const CRON_OVERRUN_CAP_MS = 10 * 60_000;
function cronTimeoutMs(schedule: string): number {
  return Math.min(SCHEDULE_PERIOD_MS[schedule]!, CRON_OVERRUN_CAP_MS);
}

/** The one line cron_run_log keeps for a run: the handler's message, or its row count. */
function reasonOf(result: CronJobResult): string {
  return result.message ?? `${result.rowsProcessed} rows`;
}

/**
 * One registry job as a site-runtime job, behind its gates. A job switched off in cron_config, inside its minimum
 * interval (from its last finish in cron_runs) or locked by another run is skipped and records no run.
 *
 * A run past cronTimeoutMs is recorded failed so /health warns, but it keeps its CRON_LOCK lease until it really
 * ends: handing the lock on would let a second run of a money job start beside it.
 */
function gatedJob(env: Env, job: CronJob, { now = false }: { now?: boolean } = {}): SiteCronJob {
  return {
    name: job.name,
    everyMinutes: cronEveryMinutes(job.schedule),
    timeoutMs: cronTimeoutMs(job.schedule),
    holdOnTimeout: true,
    run: async (_signal, { startedAt }) => {
      const runId = cronRunId(job.name, startedAt);
      try {
        const db = getDb(env);
        const [config] = await db
          .select()
          .from(cronConfig)
          .where(eq(cronConfig.cronName, job.name))
          .limit(1);
        if (!isCronEnabled(config ?? null)) return { outcome: "skipped", reason: "disabled" };
        const [last] = await db
          .select({ okAt: cronRuns.lastOkAt, failedAt: cronRuns.lastFailedAt })
          .from(cronRuns)
          .where(eq(cronRuns.name, job.name))
          .limit(1);
        const lastFinish = Math.max(last?.okAt ?? 0, last?.failedAt ?? 0);
        if (
          !now &&
          !isDueByInterval(
            lastFinish ? new Date(lastFinish) : null,
            config?.minIntervalMinutes ?? null,
            new Date(startedAt),
          )
        )
          return { outcome: "skipped", reason: "not_due" };
        return await withLease(cronLockOf(env), job.name, CRON_LOCK_LEASE_MS, async () => ({
          outcome: "ok" as const,
          reason: reasonOf(await job.handler(env, { runId })),
        }));
      } catch (err) {
        await alertCronFailure(
          env,
          getDb(env),
          {
            cronName: job.name,
            runId,
            error: errorMessage(err),
            stack: err instanceof Error ? (err.stack ?? null) : null,
          },
          new Date(),
        );
        throw err;
      }
    },
  };
}

/** A schedule's jobs in turn through runJobs; after the last one an Error names the failed ones, so Cloudflare marks the invocation failed. */
export async function runScheduledJobs(env: Env, jobs: CronJob[]): Promise<void> {
  await runJobs(
    () => env.DB,
    jobs.map((job) => gatedJob(env, job)),
    { history: CRON_HISTORY },
  );
}

/** The operator API's run_job (RUN_NOW_JOBS in registry.ts): behind the enabled gate and the lock but not the interval. */
export function runJobNowList(env: Env, jobs: (CronJob & { backup?: boolean })[]): SiteCronJob[] {
  return jobs.map((job) => ({
    ...gatedJob(env, job, { now: true }),
    ...(job.backup ? { backup: true } : {}),
  }));
}
