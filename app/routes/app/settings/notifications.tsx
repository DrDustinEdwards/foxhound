import { SaveBar } from "capsomer/react/save-bar";
import { Panel } from "capsomer/react/panel";
import { TextField } from "capsomer/react/field";
import { data, useNavigation } from "react-router";

import { AlertsSection } from "~/components/alerts-section";
import { DemoForm } from "~/lib/demo/use-demo-guard";
import { SettingsLayout, SwitchRow } from "capsomer/react/settings-row";
import { routerRenderLink } from "capsomer/react/link";
import { accounts } from "~/db";
import { eq } from "drizzle-orm";
import { accountPost, accountScope } from "~/lib/auth/context";
import { isOwner } from "~/lib/auth/roles";
import { syncPlatformCustomerEmail } from "~/lib/billing/platform-customer";
import {
  ALERT_INTENTS,
  answerAlertsAction,
  loadAlertsSection,
  type AlertActionResult,
} from "~/lib/settings/alerts-section.server";
import { applyNotificationSettings } from "~/lib/settings/apply.server";
import { openSlackWebhook } from "~/lib/notify/slack-webhook-secret.server";
import { SLACK_WEBHOOK_ERROR, SLACK_WEBHOOK_PLACEHOLDER } from "~/lib/settings/slack-webhook";
import { SAVE_FAILED } from "~/lib/settings/save-failed";

import type { Route } from "./+types/notifications";
import { noindexMeta } from "~/lib/seo/noindex";
import { errorMessage, scrubText } from "@dustinedwards/site-runtime/log";

// /settings/notifications. This is the writer of the columns the digest, Slack and notice engines are gated on. NULL renders OFF for Slack and the digest, ON for the recovered and sequence-complete notices.
// A blank notification email saves NULL: those notices and the digest skip it.

export const meta = noindexMeta("Notification Settings - Foxhound");

/** The engines' readers assume NULL means notify. */
const NULL_IS_ON = true;
const NULL_IS_OFF = false;

const WEBHOOK_OWNER_ONLY = "Only the account owner can see or change the Slack webhook.";

export async function loader({ context }: Route.LoaderArgs) {
  const { env, auth, db } = accountScope(context);
  const alertsSection = loadAlertsSection(env, db, auth.membership.accountId);
  const [row] = await db
    .select({
      notificationEmail: accounts.notificationEmail,
      slackWebhookUrl: accounts.slackWebhookUrl,
      slackNotificationsEnabled: accounts.slackNotificationsEnabled,
      digestEnabled: accounts.digestEnabled,
      recoveryNotificationsEnabled: accounts.recoveryNotificationsEnabled,
      sequenceCompleteNotificationsEnabled: accounts.sequenceCompleteNotificationsEnabled,
    })
    .from(accounts)
    .where(eq(accounts.id, auth.membership.accountId))
    .limit(1);

  const owner = isOwner(auth.membership);
  return {
    isOwner: owner,
    notificationEmail: row?.notificationEmail ?? "",
    // Opened for the owner's own form only, since whoever holds it can post to the channel; the column holds it sealed.
    slackWebhookUrl: owner
      ? ((await openSlackWebhook(env, row?.slackWebhookUrl ?? null)) ?? "")
      : "",
    slackNotificationsEnabled: row?.slackNotificationsEnabled ?? NULL_IS_OFF,
    digestEnabled: row?.digestEnabled ?? NULL_IS_OFF,
    recoveryNotificationsEnabled: row?.recoveryNotificationsEnabled ?? NULL_IS_ON,
    sequenceCompleteNotificationsEnabled: row?.sequenceCompleteNotificationsEnabled ?? NULL_IS_ON,
    alerts: await alertsSection,
  };
}

interface ActionResult {
  ok: boolean;
  /** A refusal said beside `field`. */
  error?: string;
  field?: "slackWebhookUrl";
}

/** An unchecked checkbox posts nothing: absent is OFF. */
function checked(form: FormData, name: string): boolean {
  return form.get(name) === "on";
}

export async function action({ request, context }: Route.ActionArgs) {
  const { env, auth, db, form } = await accountPost(context, request);

  // Only the alerts' own forms carry an intent.
  const intent = String(form.get("_action") ?? "");
  if ((ALERT_INTENTS as readonly string[]).includes(intent)) {
    return answerAlertsAction(db, auth.membership.accountId, form, intent);
  }

  const owner = isOwner(auth.membership);
  if (form.has("slackWebhookUrl") && !owner) {
    return data<ActionResult>(
      { ok: false, error: WEBHOOK_OWNER_ONLY, field: "slackWebhookUrl" },
      { status: 403 },
    );
  }

  // Shared with the MCP `set_notification_settings` tool.
  let result: Awaited<ReturnType<typeof applyNotificationSettings>>;
  let before:
    | {
        notificationEmail: string | null;
        platformStripeCustomerId: string | null;
      }
    | undefined;
  try {
    // Read before the write, so a changed address can be pushed to the billing customer below.
    [before] = await db
      .select({
        notificationEmail: accounts.notificationEmail,
        platformStripeCustomerId: accounts.platformStripeCustomerId,
      })
      .from(accounts)
      .where(eq(accounts.id, auth.membership.accountId))
      .limit(1);
    result = await applyNotificationSettings(env, db, auth.membership.accountId, {
      notificationEmail: form.get("notificationEmail"),
      slackWebhookUrl: owner ? String(form.get("slackWebhookUrl") ?? "") : undefined,
      slackNotificationsEnabled: checked(form, "slackNotificationsEnabled"),
      digestEnabled: checked(form, "digestEnabled"),
      recoveryNotificationsEnabled: checked(form, "recoveryNotificationsEnabled"),
      sequenceCompleteNotificationsEnabled: checked(form, "sequenceCompleteNotificationsEnabled"),
    });
  } catch (err) {
    // Logged with its stack so a D1 failure can be traced; it carries no form values.
    console.error("notification settings write failed:", scrubText(errorMessage(err)));
    return data<ActionResult>({ ok: false }, { status: 500 });
  }
  if (!result.ok) {
    return data<ActionResult>(
      {
        ok: false,
        error: result.error,
        field: result.error === SLACK_WEBHOOK_ERROR ? "slackWebhookUrl" : undefined,
      },
      { status: 400 },
    );
  }
  // A changed notification email goes to the platform billing customer. A failed push does not fail the save.
  const newEmail = result.state.notificationEmail;
  if (
    newEmail &&
    newEmail !== (before?.notificationEmail ?? null) &&
    before?.platformStripeCustomerId
  ) {
    await syncPlatformCustomerEmail(env, {
      customerId: before.platformStripeCustomerId,
      email: newEmail,
    });
  }
  return data<ActionResult>({ ok: true });
}

export default function NotificationSettings({ loaderData, actionData }: Route.ComponentProps) {
  const navigation = useNavigation();
  // An alert's toggle or delete is not a save of this form.

  const busy = navigation.state !== "idle" && !navigation.formData?.has("_action");
  const posted = actionData as (ActionResult & { action?: string }) | undefined;
  const alertResult = posted?.action ? (posted as AlertActionResult) : undefined;
  const result = posted?.action ? undefined : posted;
  const webhookError = result?.field === "slackWebhookUrl" ? result.error : undefined;
  const otherError =
    result && !result.ok && !result.field ? (result.error ?? SAVE_FAILED) : undefined;

  return (
    <SettingsLayout renderLink={routerRenderLink} title="Notifications">
      <DemoForm method="post">
        <Panel>
          <div className="fh-mb-5-5">
            <TextField
              helpPlacement="after"
              announce
              name="notificationEmail"
              type="email"
              label="Notification email"
              defaultValue={loaderData.notificationEmail}
            />
          </div>

          <div className="fh-notify-group">
            <TextField
              announce
              name="slackWebhookUrl"
              type="text"
              label="Slack webhook URL"
              defaultValue={loaderData.slackWebhookUrl}
              placeholder={loaderData.isOwner ? SLACK_WEBHOOK_PLACEHOLDER : undefined}
              help={loaderData.isOwner ? undefined : WEBHOOK_OWNER_ONLY}
              disabled={!loaderData.isOwner}
              error={webhookError}
            />
          </div>

          <SwitchRow
            name="slackNotificationsEnabled"
            label="Slack notifications"
            defaultChecked={loaderData.slackNotificationsEnabled}
          />
          <SwitchRow
            name="digestEnabled"
            label="Weekly digest, sent Mondays"
            defaultChecked={loaderData.digestEnabled}
          />
          <SwitchRow
            name="recoveryNotificationsEnabled"
            label="Payment recovered notification"
            defaultChecked={loaderData.recoveryNotificationsEnabled}
          />
          <SwitchRow
            name="sequenceCompleteNotificationsEnabled"
            label="Sequence complete notification"
            defaultChecked={loaderData.sequenceCompleteNotificationsEnabled}
          />
        </Panel>

        <SaveBar pending={busy} saved={result?.ok === true} error={otherError} />
      </DemoForm>

      <AlertsSection data={loaderData.alerts} result={alertResult} />
    </SettingsLayout>
  );
}
