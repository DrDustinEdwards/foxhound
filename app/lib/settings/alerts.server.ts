import { and, eq } from "drizzle-orm";

import type { Db } from "~/db";
import { alertHistory, alerts } from "~/db";

// Account-state writes, not money writes. The alert id is client-POSTed, so every statement pins account_id too.

interface CreateAlertInput {
  id: string;
  metric: string;
  direction: string;
  thresholdValue: number;
  label: string | null;
  channel: string;
}

/** The caller mints the id, to report it back. */
export function buildAlertInsert(db: Db, accountId: string, input: CreateAlertInput, now: Date) {
  return db.insert(alerts).values({
    id: input.id,
    accountId,
    metric: input.metric,
    direction: input.direction,
    thresholdValue: input.thresholdValue,
    channel: input.channel,
    label: input.label,
    enabled: true,
    createdAt: now,
  });
}

/** A disabled alert stays listed; `evaluateAlerts` filters on `enabled`. */
export function buildAlertEnabledUpdate(
  db: Db,
  accountId: string,
  alertId: string,
  enabled: boolean,
) {
  return db
    .update(alerts)
    .set({ enabled })
    .where(and(eq(alerts.id, alertId), eq(alerts.accountId, accountId)));
}

/** `alert_history.alert_id` REFERENCES `alerts.id`, so history rows are deleted first. */
export function buildAlertHistoryDelete(db: Db, accountId: string, alertId: string) {
  return db
    .delete(alertHistory)
    .where(and(eq(alertHistory.alertId, alertId), eq(alertHistory.accountId, accountId)));
}

export function buildAlertDelete(db: Db, accountId: string, alertId: string) {
  return db.delete(alerts).where(and(eq(alerts.id, alertId), eq(alerts.accountId, accountId)));
}
