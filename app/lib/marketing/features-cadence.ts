import {
  CRON_SCHEDULE_DAILY,
  CRON_SCHEDULE_EXPIRING_CARDS,
  CRON_SCHEDULE_MONTHLY,
  CRON_SCHEDULE_MONTHLY_AUDIT,
  CRON_SCHEDULE_RECOVERY_TICK,
  CRON_SCHEDULE_WEEKLY,
} from "~/lib/constants";
import { parseCronSchedule, WEEKDAYS, type CronShape } from "~/lib/admin/crons";
import { ordinal } from "~/lib/billing/page";
import { capitalize, plural } from "@drdustinedwards/site-helpers/text";

function shapeOf(expr: string): CronShape {
  const shape = parseCronSchedule(expr);
  if (!shape) throw new Error(`no cadence word for schedule: ${expr}`);
  return shape;
}

function cronEveryMinutes(expr: string): number {
  const shape = shapeOf(expr);
  if (shape.kind !== "every") throw new Error(`not an every-N-minutes schedule: ${expr}`);
  return shape.minutes;
}

const CADENCE = { every: "", daily: "nightly", weekly: "weekly", monthly: "monthly" } as const;

/** The cadence word for a schedule: "nightly" for a daily run (daily jobs run at night, UTC), "weekly", "monthly", or "every N minutes". */
function cronCadence(expr: string): string {
  const shape = shapeOf(expr);
  return shape.kind === "every" ? `every ${shape.minutes} minutes` : CADENCE[shape.kind];
}

/** When in its period a schedule runs: "the 1st of each month", "each Tuesday", "each night". */
function cronWhen(expr: string): string {
  const shape = shapeOf(expr);
  if (shape.kind === "monthly") return `the ${ordinal(shape.day)} of each month`;
  if (shape.kind === "weekly") return `each ${WEEKDAYS[shape.weekday]}`;
  if (shape.kind === "daily") return "each night";
  return cronCadence(expr);
}

function cronWeekday(expr: string): string {
  const shape = shapeOf(expr);
  if (shape.kind !== "weekly") throw new Error(`not a weekly schedule: ${expr}`);
  return WEEKDAYS[shape.weekday];
}

/** "daily" for a daily schedule, else its cadence word. */
function dailyOr(expr: string): string {
  return shapeOf(expr).kind === "daily" ? "daily" : cronCadence(expr);
}

export function minutesText(minutes: number): string {
  return minutes % 60 === 0 ? plural(minutes / 60, "hour") : plural(minutes, "minute");
}

export function featureCadence() {
  const tick = cronEveryMinutes(CRON_SCHEDULE_RECOVERY_TICK);
  const billingWhen = cronWhen(CRON_SCHEDULE_MONTHLY);
  const auditWhen = cronWhen(CRON_SCHEDULE_MONTHLY_AUDIT);
  const digestDay = cronWeekday(CRON_SCHEDULE_WEEKLY);
  // Each cadence word is read from the schedule its job runs on (the cron registry pairs job and schedule).
  const nightly = cronCadence(CRON_SCHEDULE_DAILY);
  const Nightly = capitalize(nightly);
  // Expiring cards run on their own schedule.
  const CardsCadence = capitalize(dailyOr(CRON_SCHEDULE_EXPIRING_CARDS));
  const daily = dailyOr(CRON_SCHEDULE_DAILY);
  const monthly = cronCadence(CRON_SCHEDULE_MONTHLY);
  const Monthly = capitalize(monthly);
  const auditCadence = cronCadence(CRON_SCHEDULE_MONTHLY_AUDIT);
  return {
    tick,
    billingWhen,
    auditWhen,
    digestDay,
    nightly,
    Nightly,
    CardsCadence,
    daily,
    monthly,
    Monthly,
    auditCadence,
  };
}

export type FeatureCadence = ReturnType<typeof featureCadence>;
