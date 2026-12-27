import { ALERT_METRICS, ALERT_DIRECTIONS } from "~/lib/constants";
import type { AlertDirection, AlertMetric } from "~/lib/constants";
import { formatMoneyShort } from "@dustinedwards/site-runtime/money";
import { currencySign } from "~/lib/money/totals";

// Client-safe: the create form renders it.

export const ALERT_METRIC_LABELS: Record<AlertMetric, string> = {
  recovery_rate_pct: "Recovery rate",
  mrr_at_risk_cents: "MRR at risk",
  active_sequences: "Active sequences",
  emails_sent_7d: "Emails sent (7d)",
  open_disputes_count: "Open disputes",
  disputes_due_48h: "Disputes due in 48h",
  dispute_amount_at_stake_cents: "Dispute amount at stake",
  high_risk_customers_count: "High-risk customers",
  intelligence_mrr_at_risk_cents: "MRR at risk (Intelligence)",
  audit_leaking_cents: "Audit: revenue leaking",
  audit_leaking_delta_cents: "Audit: leaking change vs prior month",
};

export const ALERT_DIRECTION_LABELS: Record<AlertDirection, string> = {
  below: "Drops below",
  above: "Rises above",
};

const CENTS_METRICS: ReadonlySet<string> = new Set([
  "mrr_at_risk_cents",
  "dispute_amount_at_stake_cents",
  "intelligence_mrr_at_risk_cents",
  "audit_leaking_cents",
  "audit_leaking_delta_cents",
]);

const PERCENT_METRIC = "recovery_rate_pct";

export function isCentsMetric(metric: string): boolean {
  return CENTS_METRICS.has(metric);
}

export function isAlertMetric(value: string): value is AlertMetric {
  return (ALERT_METRICS as readonly string[]).includes(value);
}

export function isAlertDirection(value: string): value is AlertDirection {
  return (ALERT_DIRECTIONS as readonly string[]).includes(value);
}

export function alertMetricLabel(metric: string): string {
  return isAlertMetric(metric) ? ALERT_METRIC_LABELS[metric] : metric;
}

/**
 * Cents metrics are in the account currency's minor unit; the recovery rate is a percent.
 */
export function formatThresholdValue(metric: string, value: number, currency: string): string {
  if (isCentsMetric(metric)) {
    return formatMoneyShort(value, currency);
  }
  if (metric === PERCENT_METRIC) return `${value}%`;
  return String(value);
}

/** Mapped, so no stored value reaches the page. */
const CONDITION_WORD: Record<AlertDirection, string> = { above: "above", below: "below" };

export function alertShortCondition(
  direction: string,
  metric: string,
  value: number,
  currency: string,
): string {
  return `${conditionWord(direction)} ${formatThresholdValue(metric, value, currency)}`;
}

/** A corrupt direction reads "crosses", true of both, rather than echoing it. */
function conditionWord(direction: string): string {
  return isAlertDirection(direction) ? CONDITION_WORD[direction] : "crosses";
}

export function alertConditionLabel(
  metric: string,
  direction: string,
  value: number,
  currency: string,
): string {
  return `${alertMetricLabel(metric)} ${alertShortCondition(direction, metric, value, currency)}`;
}

export function alertThresholdPrefix(metric: string, currency: string): string | null {
  return isCentsMetric(metric) ? currencySign(currency) : null;
}

export function alertThresholdSuffix(metric: string): string | null {
  return metric === PERCENT_METRIC ? "%" : null;
}

/** Display only; the action validates. */
export function alertFormMetric(requested: string | null): AlertMetric {
  return requested != null && isAlertMetric(requested) ? requested : ALERT_METRICS[0];
}
