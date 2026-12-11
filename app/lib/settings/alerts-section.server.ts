// The alerts part of /settings/notifications: its read and its writes. The UI is
// app/components/alerts-section.tsx.
import { data, redirect } from "react-router";

import type { Db } from "~/db";
import { loadAlertTarget } from "~/lib/intelligence/alert-notify.server";
import { accountMoneyCurrency } from "~/lib/intelligence/directory.server";
import { getAlertsView } from "~/lib/intelligence/views.server";
import { applyAlertConfig, applyAlertCreate } from "~/lib/settings/apply-alerts.server";

/** Where the alerts live. A created alert redirects here. */
const ALERTS_PAGE = "/settings/notifications";

/** The form intents the alerts part answers. */
export const ALERT_INTENTS = ["create", "toggle", "delete"] as const;

const RECENT_TRIGGERS = 20;

export async function loadAlertsSection(env: Env, db: Db, accountId: string) {
  const [view, target, currency] = await Promise.all([
    getAlertsView(db, accountId),
    loadAlertTarget(env, db, accountId),
    accountMoneyCurrency(db, accountId),
  ]);
  return {
    alerts: view.alerts,
    history: view.history.slice(0, RECENT_TRIGGERS),
    notificationEmail: target.notificationEmail,
    hasSlack: !!target.slackWebhookUrl,
    /** What every money threshold and value is in. */
    currency,
  };
}

export interface AlertActionResult {
  action: string;
  ok: boolean;
  error?: string;
}

export async function answerAlertsAction(
  db: Db,
  accountId: string,
  form: FormData,
  intent: string,
) {
  if (intent === "create") {
    const result = await applyAlertCreate(
      db,
      accountId,
      {
        metric: form.get("metric"),
        direction: form.get("direction"),
        threshold: form.get("threshold"),
        label: form.get("label"),
        channel: form.get("channel"),
      },
      new Date(),
    );
    if (!result.ok) {
      return data<AlertActionResult>(
        { action: intent, ok: false, error: result.error },
        { status: 400 },
      );
    }
    // Redirecting drops ?new=1, so the form cannot be sent twice with the same values. A refusal
    // above keeps the form open with its message.
    return redirect(ALERTS_PAGE);
  }

  if (intent === "toggle" || intent === "delete") {
    const result = await applyAlertConfig(db, accountId, {
      alertId: form.get("alertId"),
      deleted: intent === "delete",
      enabled: String(form.get("enabled") ?? "") === "true",
    });
    if (!result.ok) {
      return data<AlertActionResult>(
        { action: intent, ok: false, error: result.error },
        { status: 400 },
      );
    }
    return data<AlertActionResult>({ action: intent, ok: true });
  }

  return data<AlertActionResult>(
    { action: intent, ok: false, error: "Unknown settings action." },
    { status: 400 },
  );
}
