// A sample's dates count from today, so a sample payment is never overdue. Call these while drawing: a Worker's clock
// does not run at module load. UTC, so the server and the browser write the same day.
const DAY_MS = 86_400_000;
const SHORT = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const SPOKEN = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/** "Dec 12, 2026", `days` from today. */
export const sampleDay = (days: number): string => SHORT.format(Date.now() + days * DAY_MS);

/** "December 12", `days` from today. */
export const sampleDaySpoken = (days: number): string => SPOKEN.format(Date.now() + days * DAY_MS);

/** The `day` of the month, `monthsBack` whole months before this one. */
export function sampleMonthDay(monthsBack: number, day: number): string {
  const now = new Date();
  return SHORT.format(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsBack, day));
}
