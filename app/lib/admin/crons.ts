// Pure display helpers for /admin/platform/crons and the Overview's cron
// health, shared by both pages (not a .server module: the components render
// them).

import { ordinal } from "~/lib/billing/page";

/**
 * A run's id: its job and start (epoch ms), the key of its cron_run_log row.
 * email_sends and audit_digest_runs record it as cron_run_id, and the Crons
 * page anchors the run by it.
 */
export function cronRunId(cronName: string, startedAt: number): string {
  return `${cronName}-${startedAt}`;
}

export function cronRunAnchor(runId: string): string {
  return `run-${runId}`;
}

/** Where a run is shown: on its cron, on /admin/platform/crons. */
export function cronRunHref(runId: string): string {
  return `/admin/platform/crons#${cronRunAnchor(runId)}`;
}

export function cronAnchor(cronName: string): string {
  return `cron-${cronName}`;
}

export const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/**
 * The 0-based (Sunday first) weekday of a cron day-of-week field, as Cloudflare
 * reads it: SUN..SAT, or 1 = Sunday to 7 = Saturday.
 */
function cronWeekdayIndex(field: string): number | null {
  const named = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"].indexOf(field.toUpperCase());
  if (named !== -1) return named;
  if (!isInt(field, 1, 7)) return null;
  return Number(field) - 1;
}

function isInt(field: string, min: number, max: number): boolean {
  if (!/^\d+$/.test(field)) return false;
  const n = Number(field);
  return n >= min && n <= max;
}

/** A schedule's time of day, "03:00 UTC" style without the zone. */
export type CronTime = { hour: number; minute: number };

export type CronShape =
  | { kind: "every"; minutes: number }
  | ({ kind: "daily" } & CronTime)
  | ({ kind: "weekly"; weekday: number } & CronTime)
  | ({ kind: "monthly"; day: number } & CronTime);

/**
 * The shapes Foxhound schedules: every N minutes, daily, weekly on a day and
 * monthly on a date, all at a UTC time (Cloudflare runs cron triggers in UTC).
 * Any other shape is null.
 */
export function parseCronSchedule(expression: string): CronShape | null {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
  if (hour === "*" && dayOfMonth === "*" && month === "*" && dayOfWeek === "*") {
    if (minute === "*") return { kind: "every", minutes: 1 };
    const every = /^\*\/(\d+)$/.exec(minute);
    const n = every ? Number(every[1]) : 0;
    return n >= 1 && n <= 59 ? { kind: "every", minutes: n } : null;
  }
  if (!isInt(minute, 0, 59) || !isInt(hour, 0, 23) || month !== "*") return null;
  const at = { hour: Number(hour), minute: Number(minute) };
  if (dayOfMonth === "*" && dayOfWeek === "*") return { kind: "daily", ...at };
  const weekday = cronWeekdayIndex(dayOfWeek);
  if (dayOfMonth === "*" && weekday !== null) return { kind: "weekly", weekday, ...at };
  if (isInt(dayOfMonth, 1, 31) && dayOfWeek === "*")
    return { kind: "monthly", day: Number(dayOfMonth), ...at };
  return null;
}

/** "03:00 UTC". */
export function cronTimeText({ hour, minute }: CronTime): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")} UTC`;
}

/** A cron expression in plain words; null for a shape parseCronSchedule does not read, so the page shows the expression alone rather than a guess. */
export function describeCronSchedule(expression: string): string | null {
  const shape = parseCronSchedule(expression);
  if (!shape) return null;
  if (shape.kind === "every")
    return shape.minutes === 1 ? "Every minute" : `Every ${shape.minutes} minutes`;
  const at = cronTimeText(shape);
  if (shape.kind === "daily") return `Daily at ${at}`;
  if (shape.kind === "weekly") return `${WEEKDAYS[shape.weekday]}s at ${at}`;
  return `Monthly on the ${ordinal(shape.day)} at ${at}`;
}

export const CRONS_PATH = "/admin/platform/crons";

/** The confirm page that enables one switched-off cron (it needs the cron's typed phrase). */
export function cronEnableHref(cronName: string): string {
  return `${CRONS_PATH}?enable=${encodeURIComponent(cronName)}`;
}

/**
 * "1 failed run in the last 24 hours", "3 failed runs in the last 24 hours".
 */
export function failedRunsWords(count: number): string {
  return count === 1
    ? "1 failed run in the last 24 hours"
    : `${count} failed runs in the last 24 hours`;
}
