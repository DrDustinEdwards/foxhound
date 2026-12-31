import { parseMoneyInput } from "@dustinedwards/site-runtime/money";
import { and, eq, exists, gt } from "drizzle-orm";
import { ALERT_DIRECTIONS } from "~/lib/constants";
import type { Db } from "~/db";
import { alerts } from "~/db";
import { accountMoneyCurrency } from "~/lib/intelligence/directory.server";

import { isAlertDirection, isAlertMetric, isCentsMetric } from "./alert-metrics";
import {
  buildAlertDelete,
  buildAlertEnabledUpdate,
  buildAlertHistoryDelete,
  buildAlertInsert,
} from "./alerts.server";
import { asBoolean, asLabel } from "./setting-input";
import { type ApplyResult, type WriteTrace, commit } from "./apply.server";

interface AlertCreateState {
  id: string;
  metric: string;
  direction: string;
  thresholdValue: number;
  label: string | null;
  channel: string;
}

export { ALERT_DIRECTIONS };

const ALERT_CHANNELS = ["email", "slack"] as const;

const ALERT_METRIC_ERROR = "Choose a metric Foxhound tracks.";
const ALERT_DIRECTION_ERROR = "Choose a direction: above or below.";
const ALERT_THRESHOLD_ERROR = "Enter a threshold of zero or more.";
const ALERT_CHANNEL_ERROR = "Choose a channel: email or Slack.";
const ALERT_NOT_FOUND_ERROR = "Select an alert.";
/** Each enabled alert is evaluated on every run, and an agent can create them in a loop. */
export const MAX_ALERTS = 50;
const ALERT_LIMIT_ERROR = `An account holds up to ${MAX_ALERTS} alerts. Delete one first.`;

/** Checked against the evaluator's lists, not the form's. */
export async function applyAlertCreate(
  db: Db,
  accountId: string,
  input: {
    metric: unknown;
    direction: unknown;
    threshold: unknown;
    label?: unknown;
    channel?: unknown;
  },
  now: Date,
  trace?: WriteTrace,
): Promise<ApplyResult<AlertCreateState>> {
  const metric = typeof input.metric === "string" ? input.metric : "";
  const direction = typeof input.direction === "string" ? input.direction : "";
  if (!isAlertMetric(metric)) return { ok: false, error: ALERT_METRIC_ERROR };
  if (!isAlertDirection(direction)) return { ok: false, error: ALERT_DIRECTION_ERROR };

  const raw =
    typeof input.threshold === "number"
      ? String(input.threshold)
      : String(input.threshold ?? "").trim();
  const parsed = Number(raw);
  if (!raw || !Number.isFinite(parsed) || parsed < 0) {
    return { ok: false, error: ALERT_THRESHOLD_ERROR };
  }
  // Typed in the account's currency, stored in its minor unit, as the evaluator's amounts are (JPY has no cents).
  const thresholdValue = isCentsMetric(metric)
    ? parseMoneyInput(raw, await accountMoneyCurrency(db, accountId))
    : parsed;
  if (thresholdValue === null) return { ok: false, error: ALERT_THRESHOLD_ERROR };
  const label = asLabel(input.label, "the label");
  if (!label.ok) return label;
  const channel = String(input.channel || "email");
  if (!(ALERT_CHANNELS as readonly string[]).includes(channel)) {
    return { ok: false, error: ALERT_CHANNEL_ERROR };
  }

  if ((await db.$count(alerts, eq(alerts.accountId, accountId))) >= MAX_ALERTS) {
    return { ok: false, error: ALERT_LIMIT_ERROR };
  }

  const state: AlertCreateState = {
    id: crypto.randomUUID(),
    metric,
    direction,
    thresholdValue,
    label: label.value,
    channel,
  };
  const fields = ["metric", "direction", "threshold_value", "label", "channel"];
  // Counted again in the insert's own batch: parallel creates all pass the check above.
  const overLimit = db
    .delete(alerts)
    .where(
      and(
        eq(alerts.id, state.id),
        gt(db.$count(alerts, eq(alerts.accountId, accountId)), MAX_ALERTS),
      ),
    );
  await commit(
    db,
    accountId,
    fields,
    [buildAlertInsert(db, accountId, state, now), overLimit],
    trace,
    exists(db.select({ id: alerts.id }).from(alerts).where(eq(alerts.id, state.id))),
  );
  if ((await db.$count(alerts, eq(alerts.id, state.id))) === 0) {
    return { ok: false, error: ALERT_LIMIT_ERROR };
  }
  return { ok: true, fields, state };
}

interface AlertConfigState {
  id: string;
  enabled: boolean;
  deleted: boolean;
}

/** Another account's id is refused. */
export async function applyAlertConfig(
  db: Db,
  accountId: string,
  input: { alertId: unknown; enabled?: unknown; deleted?: unknown },
  trace?: WriteTrace,
): Promise<ApplyResult<AlertConfigState>> {
  const alertId = typeof input.alertId === "string" ? input.alertId.trim() : "";
  if (!alertId) return { ok: false, error: ALERT_NOT_FOUND_ERROR };

  const owned = await db
    .select({ id: alerts.id })
    .from(alerts)
    .where(and(eq(alerts.id, alertId), eq(alerts.accountId, accountId)))
    .limit(1);
  if (owned.length === 0) return { ok: false, error: ALERT_NOT_FOUND_ERROR };

  if (asBoolean(input.deleted)) {
    const fields = ["deleted"];
    await commit(
      db,
      accountId,
      fields,
      [buildAlertHistoryDelete(db, accountId, alertId), buildAlertDelete(db, accountId, alertId)],
      trace,
    );
    return { ok: true, fields, state: { id: alertId, enabled: false, deleted: true } };
  }

  const enabled = asBoolean(input.enabled);
  const fields = ["enabled"];
  await commit(
    db,
    accountId,
    fields,
    buildAlertEnabledUpdate(db, accountId, alertId, enabled),
    trace,
  );
  return { ok: true, fields, state: { id: alertId, enabled, deleted: false } };
}
