// Pure and shared, so the payments list and the dashboard preview cannot drift.

/**
 * The customer's OTHER failures: the row on screen is one of the total. Clamped, so a stale map never renders a
 * negative count.
 */
export function priorFailureCount(totalForCustomer: number | undefined): number {
  return Math.max(0, (totalForCustomer ?? 0) - 1);
}
