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

// Every scheduled job runs through site-runtime's runJobs (cron_runs, read by /health; cron_run_log, read by admin and
// alerts) behind three gates in order: config-enabled, min-interval, the per-cron DO lock.

export interface CronJobResult {
  rowsProcessed: number;
  message?: string;
}
/** Its id, so email_sends and audit_digest_runs rows can name the run. */
interface CronRunContext {
  runId: string;
}
export type CronHandler = (env: Env, ctx?: CronRunContext) => Promise<CronJobResult>;

/** A failed step does not skip the rest; then it throws, failed steps first (cron_run_log keeps 500 characters). */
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

/** 1,500 runs is over a day of the every-minute job. runJobs prunes as it writes. */
export const CRON_HISTORY: CronHistory = { keep: 1500, retentionDays: RETENTION_CRON_LOG_DAYS };

/** cron_runs and /health's cronCheck judge staleness by this. */
export function cronEveryMinutes(schedule: string): number {
  return SCHEDULE_PERIOD_MS[schedule]! / 60_000;
}

/** Past its period (at most ten minutes) a run is recorded failed: Cloudflare stops a Cron Trigger at fifteen, and the daily 03:00 jobs share one invocation. */
const CRON_OVERRUN_CAP_MS = 10 * 60_000;
function cronTimeoutMs(schedule: string): number {
  return Math.min(SCHEDULE_PERIOD_MS[schedule]!, CRON_OVERRUN_CAP_MS);
}

function reasonOf(result: CronJobResult): string {
  return result.message ?? `${result.rowsProcessed} rows`;
}

/**
 * A skipped job records no run. A run past its timeout is recorded failed but keeps its CRON_LOCK lease until it
 * really ends, so a second run of a money job cannot start beside it.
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

/** After the last job, throws naming the failed ones so Cloudflare marks the invocation failed. */
export async function runScheduledJobs(env: Env, jobs: CronJob[]): Promise<void> {
  await runJobs(
    () => env.DB,
    jobs.map((job) => gatedJob(env, job)),
    { history: CRON_HISTORY },
  );
}

/** The operator API's run_job: behind the enabled gate and the lock, not the interval. */
export function runJobNowList(env: Env, jobs: (CronJob & { backup?: boolean })[]): SiteCronJob[] {
  return jobs.map((job) => ({
    ...gatedJob(env, job, { now: true }),
    ...(job.backup ? { backup: true } : {}),
  }));
}
