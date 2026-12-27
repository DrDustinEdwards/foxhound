// Pure evaluation and the statements that record a firing. alert-run.server.ts sends (alert-notify.server.ts),
// then records.

import type { Db } from "~/db";
import { alertHistory } from "~/db";
import { DAY_MS, HOUR_MS } from "~/lib/constants";

export interface AlertConfig {
  id: string;
  accountId: string;
  metric: string;
  thresholdValue: number;
  direction: string;
  channel: string;
  lastTriggeredAt: Date | null;
}

const ALERT_COOLDOWN_MS = DAY_MS;

/** The tick's start drifts; without a margin a run a second earlier than yesterday's finds the alert still cooling
 *  and a steady breach is mailed every other day. */
const ALERT_COOLDOWN_MARGIN_MS = HOUR_MS;

export const ALERT_COOLDOWN_WINDOW_MS = ALERT_COOLDOWN_MS - ALERT_COOLDOWN_MARGIN_MS;

export function breachesThreshold(
  direction: string,
  actualValue: number,
  thresholdValue: number,
): boolean {
  return direction === "above" ? actualValue > thresholdValue : actualValue < thresholdValue;
}

/** A metric that stays past its threshold is mailed again each day, not once per crossing. */
function inAlertCooldown(lastTriggeredAt: Date | null, nowMs: number): boolean {
  if (!lastTriggeredAt) return false;
  const lastMs = lastTriggeredAt.getTime();
  if (!Number.isFinite(lastMs)) return false;
  return nowMs - lastMs < ALERT_COOLDOWN_WINDOW_MS;
}

export interface AlertFiring {
  alertId: string;
  accountId: string;
  metric: string;
  thresholdValue: number;
  direction: string;
  actualValue: number;
  channel: string;
}

/** A metric with no computed value this run is skipped (a configuration issue, not a breach). */
export function evaluateAlerts(
  configs: AlertConfig[],
  metrics: Record<string, number>,
  nowMs: number,
): AlertFiring[] {
  const firings: AlertFiring[] = [];
  for (const alert of configs) {
    const actualValue = metrics[alert.metric];
    if (actualValue === undefined) continue;
    if (!breachesThreshold(alert.direction, actualValue, alert.thresholdValue)) continue;
    if (inAlertCooldown(alert.lastTriggeredAt, nowMs)) continue;
    firings.push({
      alertId: alert.id,
      accountId: alert.accountId,
      metric: alert.metric,
      thresholdValue: alert.thresholdValue,
      direction: alert.direction,
      actualValue,
      channel: alert.channel,
    });
  }
  return firings;
}

/** Written after the notification was attempted. */
export function buildAlertHistoryInsert(
  db: Db,
  firing: AlertFiring,
  firedAt: Date,
  notificationSent: boolean,
) {
  return db.insert(alertHistory).values({
    alertId: firing.alertId,
    accountId: firing.accountId,
    metric: firing.metric,
    thresholdValue: firing.thresholdValue,
    direction: firing.direction,
    actualValue: firing.actualValue,
    channel: firing.channel,
    firedAt,
    notificationSent,
  });
}

// The cross-product check has no alert row: its alert_history row (no alert_id) is the 24 hour cooldown.

export const CRITICAL_CUSTOMERS_METRIC = "cross_product_critical";

/** Channel is "email" when neither channel was available. */
export function buildCriticalAlertHistoryInsert(
  db: Db,
  input: {
    accountId: string;
    count: number;
    channel: "email" | "slack" | "none";
    notificationSent: boolean;
    firedAt: Date;
  },
) {
  return db.insert(alertHistory).values({
    alertId: null,
    accountId: input.accountId,
    metric: CRITICAL_CUSTOMERS_METRIC,
    thresholdValue: 0,
    direction: "above",
    actualValue: input.count,
    channel: input.channel === "none" ? "email" : input.channel,
    firedAt: input.firedAt,
    notificationSent: input.notificationSent,
  });
}
