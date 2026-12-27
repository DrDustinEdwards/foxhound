// Pure cron gating, testable without a DB or Durable Object.

export interface CronConfigRow {
  enabled: boolean;
  minIntervalMinutes: number | null;
}

/** A job is on unless cron_config disables it. */
export function isCronEnabled(config: CronConfigRow | null): boolean {
  return config?.enabled ?? true;
}

/** No interval, or no prior run, means due. */
export function isDueByInterval(
  lastFinishedAt: Date | null,
  minIntervalMinutes: number | null,
  now: Date,
): boolean {
  if (!minIntervalMinutes || !lastFinishedAt) return true;
  return now.getTime() - lastFinishedAt.getTime() >= minIntervalMinutes * 60 * 1000;
}
