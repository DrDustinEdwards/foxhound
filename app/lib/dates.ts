const SHORT_MONTH = new Intl.DateTimeFormat("en-US", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** "Sep 2025", pinned to UTC so server and browser agree: the churn and expiring-card charts' months, and "Customer since". Capsomer's formatDate has no short month-and-year style. */
export function formatShortMonth(date: Date | number): string {
  return SHORT_MONTH.format(date);
}
