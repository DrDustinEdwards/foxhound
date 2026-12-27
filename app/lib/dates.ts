const SHORT_MONTH = new Intl.DateTimeFormat("en-US", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** Pinned to UTC so server and browser agree. Capsomer's formatDate has no short month-and-year style. */
export function formatShortMonth(date: Date | number): string {
  return SHORT_MONTH.format(date);
}
