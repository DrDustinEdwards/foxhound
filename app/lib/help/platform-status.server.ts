import { inArray } from "drizzle-orm";

import { cronRuns, type Db } from "~/db";

// /help's Platform status panel. `cron_runs` keeps one row per cron; the newer of `last_ok_at` and
// `last_failed_at` says whether the last run failed.

export type CronDisplayStatus = "ok" | "stale" | "error" | "pending";

export interface CronStatusRow {
  cronName: string;
  label: string;
  status: CronDisplayStatus;
  lastSucceededAt: Date | null;
}

/** The crons a merchant sees, in page order, with minutes of slack before each reads stale. Operator-only crons stay
 *  hidden. Disputes have no cron (webhook-driven), so `intelligence` takes that slot. */
const VISIBLE_CRONS = {
  "recovery-tick": { label: "Recovery sequences", staleMinutes: 90 },
  "winback-send": { label: "Win-back sequences", staleMinutes: 90 },
  "expiring-cards": { label: "Expiring card alerts", staleMinutes: 1500 },
  intelligence: { label: "Customer health scoring", staleMinutes: 1500 },
} as const;
type VisibleCron = keyof typeof VISIBLE_CRONS;

/** A skipped run (disabled, not due, locked) records nothing, so a paused cron reads stale, not failed. */
export function cronDisplayStatus(
  lastRunStatus: string | null,
  lastSucceededAt: Date | null,
  nowMs: number,
  cronName: VisibleCron,
): CronDisplayStatus {
  if (lastRunStatus === "failed") return "error";
  if (!lastSucceededAt) return "pending";
  const ageMinutes = (nowMs - lastSucceededAt.getTime()) / 60_000;
  return ageMinutes > VISIBLE_CRONS[cronName].staleMinutes ? "stale" : "ok";
}

export async function getVisibleCronStatus(db: Db, nowMs: number): Promise<CronStatusRow[]> {
  const rows = await db
    .select({ name: cronRuns.name, okAt: cronRuns.lastOkAt, failedAt: cronRuns.lastFailedAt })
    .from(cronRuns)
    .where(inArray(cronRuns.name, Object.keys(VISIBLE_CRONS)));
  const byName = new Map(rows.map((r) => [r.name, r]));

  return (Object.keys(VISIBLE_CRONS) as VisibleCron[]).map((cronName) => {
    const row = byName.get(cronName);
    const lastSucceededAt = row?.okAt == null ? null : new Date(row.okAt);
    const lastRunStatus =
      row?.failedAt != null && row.failedAt > (row.okAt ?? 0) ? "failed" : row ? "ok" : null;
    return {
      cronName,
      label: VISIBLE_CRONS[cronName].label,
      status: cronDisplayStatus(lastRunStatus, lastSucceededAt, nowMs, cronName),
      lastSucceededAt,
    };
  });
}
