import { cronTickerOf } from "~/lib/bindings.server";
import { ensureTickerArmed } from "@dustinedwards/site-runtime/cron-lock";

import {
  CRON_SCHEDULE_MINUTE,
  CRON_SCHEDULE_RECOVERY_TICK,
  CRON_TICKER_INSTANCE_NAME,
} from "~/lib/constants";

import { runScheduledJobs } from "./run";

// The five-minute ticker's logic; workers/cron-ticker.ts is the Durable Object shell, which vitest cannot load. A
// trigger run and an alarm run in one window meet the lock or run in turn, and the per-step and per-send claims stop
// double charges and sends.

/**
 * Every five-minute job, then site-api-maintenance. The shared CronTicker re-arms the alarm BEFORE calling this and
 * swallows its closing throw, which a retried alarm would otherwise turn into a second run.
 */
export async function runTickerJobs(env: Env): Promise<void> {
  // Dynamic so the registry's billing, AI and recovery graph stays out of module init.
  const { jobsForSchedule } = await import("./registry");
  await runScheduledJobs(env, [
    ...jobsForSchedule(CRON_SCHEDULE_RECOVERY_TICK),
    ...jobsForSchedule(CRON_SCHEDULE_MINUTE),
  ]);
}

/**
 * Called from scheduled() and queue(), never fetch(). Never throws.
 */
export function ensureCronTickerArmed(env: Env): Promise<void> {
  return ensureTickerArmed(cronTickerOf(env), CRON_TICKER_INSTANCE_NAME);
}
