/** A churn rate in basis points as "1.2%". Null is "not measured yet", never 0.0%, which would read as no churn. */
export function churnRateLabel(bps: number | null): string {
  return bps === null ? "not measured yet" : `${(bps / 100).toFixed(1)}%`;
}
