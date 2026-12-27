import { describe, expect, it } from "vitest";

import config from "../cloudflare.config";
import { CRON_JOBS, jobsForSchedule } from "~/lib/cron/registry";

import {
  CRON_SCHEDULE_DAILY,
  CRON_SCHEDULE_MONTHLY,
  CRON_SCHEDULE_MONTHLY_AUDIT,
  CRON_SCHEDULE_RECOVERY_TICK,
} from "~/lib/constants";

// Schedules are read from the scheduled triggers in cloudflare.config.ts, so the check fails in both directions.
const WRANGLER_CRONS: string[] = (config.worker.triggers ?? []).flatMap((t) =>
  t.type === "scheduled" ? [t.schedule] : [],
);

describe("cron registry", () => {
  it("job names are unique", () => {
    const names = CRON_JOBS.map((j) => j.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("every job schedule is wired in the config triggers", () => {
    for (const job of CRON_JOBS) {
      expect(WRANGLER_CRONS, `${job.name} would never fire`).toContain(job.schedule);
    }
  });

  it("every wired trigger has a job, so a dead cron expression is caught", () => {
    const scheduled = new Set(CRON_JOBS.map((j) => j.schedule));
    for (const cron of WRANGLER_CRONS) {
      expect(scheduled, `${cron} wakes the Worker and dispatches nothing`).toContain(cron);
    }
  });

  it("dispatches intelligence sync, AI, retention and backup on the daily schedule", () => {
    const names = jobsForSchedule(CRON_SCHEDULE_DAILY).map((j) => j.name);
    expect(names).toContain("intelligence");
    expect(names).toContain("retention");
    expect(names).toContain("backup");
  });

  it.each([
    ["billing on the monthly schedule", CRON_SCHEDULE_MONTHLY, ["billing-monthly"]],
    ["the monthly audit alone on its schedule", CRON_SCHEDULE_MONTHLY_AUDIT, ["monthly-audit"]],
    [
      "the recovery tick, the win-back send, alerts, the dispute reminder and the setup notices on the high-cadence schedule",
      CRON_SCHEDULE_RECOVERY_TICK,
      ["recovery-tick", "winback-send", "dispute-reminders", "setup-notices", "alerts-evaluate"],
    ],
  ])("dispatches %s", (_name, schedule, jobs) => {
    expect(jobsForSchedule(schedule).map((j) => j.name)).toEqual(jobs);
  });
});
