import { SaveBar } from "capsomer/react/save-bar";
import { useShownFor } from "capsomer/react/hooks";
import { TextField } from "capsomer/react/field";
import { data, useNavigation } from "react-router";
import { Button } from "capsomer/react/button";

import { DemoForm } from "~/lib/demo/use-demo-guard";
import { SettingsLayout, SwitchRow } from "capsomer/react/settings-row";
import { routerRenderLink } from "capsomer/react/link";
import { accounts } from "~/db";
import {
  RECOVERY_SWITCH_LABEL,
  WINBACK_TOGGLE_LABEL,
  EXPIRING_CARD_TOGGLE_LABEL,
  ONE_TIME_EMAILS_TOGGLE_LABEL,
  ONE_TIME_MAX_AGE_DAYS,
  RECOVERY_MAX_AGE_DAYS,
} from "~/lib/constants";
import { eq } from "drizzle-orm";
import { accountPost, accountScope } from "~/lib/auth/context";
import { REPLY_TO_EMAIL_MAX_LENGTH } from "~/lib/settings/reply-to";
import { UPDATE_PAGE_URL_MAX_LENGTH } from "~/lib/settings/update-page";
import { SENDER_NAME_MAX_LENGTH } from "~/lib/settings/sender-name";
import { SAVE_FAILED } from "~/lib/settings/save-failed";
import { applyFeatureSettings } from "~/lib/settings/apply.server";
import { applySenderName } from "~/lib/settings/apply-sender-voice.server";
import { getPrimarySenderConnection } from "~/lib/settings/queries.server";
import {
  addSenderDomain,
  checkSenderDomain,
  readSenderDomain,
  removeSenderDomain,
  type SenderDomainResult,
} from "~/lib/settings/sender-domain.server";
import { sesConfig } from "~/lib/email/ses";
import { SenderDomainCard } from "~/components/sender-domain";
import { sendTestEmail } from "~/lib/settings/test-email.server";

import { WINBACK_METADATA_KEY } from "~/lib/recovery/winback-metadata";
import type { Route } from "./+types/email";
import { noindexMeta } from "~/lib/seo/noindex";
import { errorMessage, logEvent, scrubText } from "@dustinedwards/site-runtime/log";

// /settings/email: the phone-only back link, the title and its line, one card holding Sender name, Reply-to email and the Send test email button, and under the card, right-aligned, Saved or the failure sentence beside Save changes. Each field is Capsomer's TextField, its help under the input. This page is the writer of `sender_name`; without it every recovery email's From display name fell back to "your subscription".
// THE SENDING ADDRESS (components/sender-domain.tsx, settings/sender-domain.server.ts): the merchant's own, delivered through Amazon SES once its domain is verified. `reply_to_email` has its reader: send.ts sets Reply-To on merchant-customer email only when a valid address is saved, and none otherwise, so a reply goes to the From. It has a server-side format check and a 254-character bound (app/lib/settings/reply-to.ts).
// `sender_name` is OPTIONAL and BOUNDED AT 80: an empty box writes null and delivers through the `|| 'Support'` fallback.
// The route's own action writes (no shared /settings/update handler).
// THE TEST EMAIL'S OUTCOMES: "Sent! Check your inbox" or "Failed. Try again.", going back to "Send test email" after four seconds. Foxhound's send path also refuses a suppressed address, where "Try again" would not help, so that outcome says why nothing was sent.
// THE TEST BUTTON SITS IN THE CARD BUT POSTS ITS OWN FORM, through the HTML `form` attribute: a submit button owned by the save form would be the one an Enter key in the sender name presses, and would send mail. Owned by its own ReadOnlyForm it keeps the demo refusal and works without script.

// THE RECOVERY EMAILS CARD: the master switch (accounts.live_sends_enabled, off until the merchant turns it on: no customer is emailed and no card retried before that), win-back sequences and expiring card alerts, the switches that turn emails to customers on or off. It keeps its own form and save bar, and the NULL-is-ON pair: a merchant who never touched it has both on.

export const meta = noindexMeta("Email Settings - Foxhound");

const NULL_IS_ON = true;

const RECOVERY_SWITCH_HELP = `While this is off, Foxhound records failed payments but emails no customer and retries no card. The first time you turn it on, recovery starts for unpaid invoices that failed in the last ${RECOVERY_MAX_AGE_DAYS} days and one-time payments that failed in the last ${ONE_TIME_MAX_AGE_DAYS}. If you turn it off after that, emails and retries that come due while it is off are skipped for good.`;

/** What the one-time switch does, and that it works inside the master switch: with that off nothing is sent at all. */
const ONE_TIME_EMAILS_HELP = `When a one-time payment fails (Checkout, a Payment Link, your own checkout or a payment made in the Dashboard), Foxhound emails the customer a link to finish it. The first email waits an hour, and nothing is sent if they have already paid. Turn this off if you only want Foxhound to recover subscriptions and invoices. Turning it off also stops the emails still to come for one-time payments that have already failed. Failed one-time payments still show in your dashboard either way. Nothing is sent while "${RECOVERY_SWITCH_LABEL}" is off.`;

const WINBACK_HELP = `Win-back: up to three emails to a customer who chose to cancel, each with a button that starts the same plan again at the same price. Only for plans you still sell. Turn this off if a canceled plan should not be sold again; buttons already sent stop working too. To leave out one plan or subscription, set the metadata ${WINBACK_METADATA_KEY} to off on it in Stripe. Nothing is sent while "${RECOVERY_SWITCH_LABEL}" is off.`;

const TEST_IDLE = "Send test email";
const TEST_SENDING = "Sending...";
const TEST_SENT = "Sent! Check your inbox";
const TEST_FAILED = "Failed. Try again.";
/** The suppressed outcome. The send path refuses an address after an unsubscribe from this account (suppression.ts) or a bounce or complaint event (events.ts), and on nothing else. */
const TEST_SUPPRESSED =
  "Not sent. Your address is blocked after an unsubscribe, bounce or complaint.";
const TEST_RESULT_MS = 4000;

const UPDATE_PAGE_HELP =
  "Your own page where a customer can change their card. Emails about a failed subscription payment or an expiring card link here instead of Foxhound's page. The new card must be saved in Stripe as the customer's or the subscription's default.";

const TEST_FORM_ID = "settings-test-email";

export async function loader({ context }: Route.LoaderArgs) {
  const { env, auth, db } = accountScope(context);
  const [connection, senderDomain, [features]] = await Promise.all([
    getPrimarySenderConnection(db, auth.membership.accountId),
    readSenderDomain(db, auth.membership.accountId),
    db
      .select({
        winbackNotificationsEnabled: accounts.winbackNotificationsEnabled,
        expiringCardNotificationsEnabled: accounts.expiringCardNotificationsEnabled,
        liveSendsEnabled: accounts.liveSendsEnabled,
        oneTimeEmailsEnabled: accounts.oneTimeEmailsEnabled,
      })
      .from(accounts)
      .where(eq(accounts.id, auth.membership.accountId))
      .limit(1),
  ]);
  return {
    connectionId: connection?.id ?? null,
    senderName: connection?.senderName ?? "",
    replyToEmail: connection?.replyToEmail ?? "",
    updatePageUrl: connection?.updatePageUrl ?? "",
    senderDomain,
    senderDomainAvailable: sesConfig(env) !== null,
    winbackNotificationsEnabled: features?.winbackNotificationsEnabled ?? NULL_IS_ON,
    expiringCardNotificationsEnabled: features?.expiringCardNotificationsEnabled ?? NULL_IS_ON,
    liveSendsEnabled: features?.liveSendsEnabled ?? false,
    oneTimeEmailsEnabled: features?.oneTimeEmailsEnabled ?? true,
  };
}

type SenderField = "senderName" | "replyToEmail" | "updatePageUrl";

interface ActionResult {
  action: string;
  ok: boolean;
  /** A refusal, said beside `field` when it names one, else in the save bar. */
  error?: string;
  field?: SenderField;
  /** The test email's named outcome (EmailSendStatus). */
  status?: string;
}

/** Which field a refusal from applySenderName belongs to. Its sentences name the field they are about; "Connect Stripe..." names none. */
function fieldOf(error: string): SenderField | undefined {
  if (/^Sender name\b/.test(error)) return "senderName";
  if (/reply-to/i.test(error)) return "replyToEmail";
  if (/^Update payment page\b/.test(error)) return "updatePageUrl";
  return undefined;
}

const SENDER_DOMAIN_ACTIONS: Record<
  string,
  ((env: Env, accountId: string, form: FormData) => Promise<SenderDomainResult>) | undefined
> = {
  "domain-add": (env, accountId, form) =>
    addSenderDomain(env, accountId, form.get("senderAddress"), new Date()),
  "domain-check": (env, accountId) => checkSenderDomain(env, accountId, new Date()),
  "domain-remove": (env, accountId) => removeSenderDomain(env, accountId),
};

export async function action({ request, context }: Route.ActionArgs) {
  const { env, auth, db, accountId, form, intent } = await accountPost(context, request, "_action");

  if (intent === "sender") {
    // THE SENDER BRANCH'S CORE is in apply.server.ts, shared with the MCP `set_sender_name` tool, so an agent is refused with this form's own sentences. The name stays OPTIONAL: an empty box writes null and delivers through the `|| 'Support'` fallback.
    let result: Awaited<ReturnType<typeof applySenderName>>;
    try {
      result = await applySenderName(db, accountId, {
        connectionId: form.get("connectionId"),
        senderName: form.get("senderName"),
        // Sent only when the form carries the field (`formData.has('reply_to_email')`).
        replyToEmail: form.has("replyToEmail") ? form.get("replyToEmail") : undefined,
        updatePageUrl: form.has("updatePageUrl") ? form.get("updatePageUrl") : undefined,
      });
    } catch (err) {
      // A failed update answers with the SaveBar sentence, not an error page. The error's message is logged through scrubText, which cuts out the bound parameters a Drizzle failure repeats (the reply-to address, the sender name), so the line carries no form values.
      console.error("email settings write failed:", scrubText(errorMessage(err)));
      return data<ActionResult>({ action: intent, ok: false }, { status: 500 });
    }
    if (!result.ok) {
      return data<ActionResult>(
        { action: intent, ok: false, error: result.error, field: fieldOf(result.error) },
        { status: 400 },
      );
    }
    return data<ActionResult>({ action: intent, ok: true });
  }

  if (intent === "features") {
    // FOUR columns, through the shared apply layer so this form and the MCP `set_feature_settings` tool cannot disagree. A checkbox posts its name only when checked, so an absent key is OFF.
    try {
      await applyFeatureSettings(db, accountId, {
        winbackNotificationsEnabled: form.get("winbackNotificationsEnabled") === "on",
        expiringCardNotificationsEnabled: form.get("expiringCardNotificationsEnabled") === "on",
        liveSendsEnabled: form.get("liveSendsEnabled") === "on",
        oneTimeEmailsEnabled: form.get("oneTimeEmailsEnabled") === "on",
      });
    } catch (err) {
      console.error("feature settings write failed:", scrubText(errorMessage(err)));
      return data<ActionResult>({ action: intent, ok: false }, { status: 500 });
    }
    return data<ActionResult>({ action: intent, ok: true });
  }

  const domainAction = SENDER_DOMAIN_ACTIONS[intent];
  if (domainAction) {
    try {
      const result = await domainAction(env, accountId, form);
      return result.ok
        ? data<ActionResult>({ action: intent, ok: true })
        : data<ActionResult>({ action: intent, ok: false, error: result.error }, { status: 400 });
    } catch (err) {
      logEvent(
        "sender_domain_write_failed",
        { error: scrubText(errorMessage(err)) },
        { level: "error" },
      );
      return data<ActionResult>({ action: intent, ok: false, error: SAVE_FAILED }, { status: 500 });
    }
  }

  if (intent === "test-email") {
    // The address is the SESSION user's, never the form's, so this cannot be pointed at a third party. It sends with the account's live sending off, because its audience is "preview".
    try {
      const { result } = await sendTestEmail(env, accountId, auth.email);
      return data<ActionResult>({
        action: intent,
        ok: result.status === "sent",
        status: result.status,
      });
    } catch (err) {
      // sendTestEmail returns a named outcome for every refused send; what throws is the read before it.
      console.error("test email failed:", scrubText(errorMessage(err)));
      return data<ActionResult>({ action: intent, ok: false, status: "failed" }, { status: 500 });
    }
  }

  return data<ActionResult>(
    { action: intent, ok: false, error: "Unknown settings action." },
    { status: 400 },
  );
}

function testOutcome(result: ActionResult | undefined): string | null {
  if (!result) return null;
  if (result.ok) return TEST_SENT;
  if (result.status === "suppressed") return TEST_SUPPRESSED;
  return TEST_FAILED;
}

export default function EmailSettings({ loaderData, actionData }: Route.ComponentProps) {
  const { connectionId, senderName, replyToEmail, updatePageUrl } = loaderData;
  const result = actionData as ActionResult | undefined;
  const navigation = useNavigation();
  const pendingAction =
    navigation.state === "idle" ? null : String(navigation.formData?.get("_action") ?? "");
  const saveResult = result?.action === "sender" ? result : undefined;
  const featuresResult = result?.action === "features" ? result : undefined;
  // The test email's last outcome, held four seconds and then dropped, so the button goes back to "Send test email".
  const [testResult] = useShownFor(
    result?.action === "test-email" ? result : undefined,
    TEST_RESULT_MS,
  );
  const outcome = pendingAction === "test-email" ? null : testOutcome(testResult);

  const fieldError = (field: SenderField) =>
    saveResult?.field === field ? saveResult.error : undefined;
  const barError =
    saveResult && !saveResult.ok && !saveResult.field
      ? (saveResult.error ?? SAVE_FAILED)
      : undefined;

  return (
    <SettingsLayout renderLink={routerRenderLink} title="Email">
      <DemoForm method="post">
        <input type="hidden" name="_action" value="sender" />
        <input type="hidden" name="connectionId" value={connectionId ?? ""} />
        <section className="cap-panel">
          <div className="cap-panel-body">
            <div className="fh-mb-5-5">
              <TextField
                announce
                name="senderName"
                type="text"
                label="Sender name"
                defaultValue={senderName}
                placeholder="e.g. Alex from Acme"
                maxLength={SENDER_NAME_MAX_LENGTH}
                error={fieldError("senderName")}
              />
            </div>

            <div className="fh-mb-6">
              <TextField
                announce
                name="replyToEmail"
                type="email"
                label="Reply-to email"
                defaultValue={replyToEmail}
                placeholder="support@yourapp.com"
                maxLength={REPLY_TO_EMAIL_MAX_LENGTH}
                error={fieldError("replyToEmail")}
              />
            </div>

            <div className="fh-mb-6">
              <TextField
                announce
                name="updatePageUrl"
                type="url"
                label="Update payment page (optional)"
                help={UPDATE_PAGE_HELP}
                defaultValue={updatePageUrl}
                placeholder="https://yourapp.com/billing"
                maxLength={UPDATE_PAGE_URL_MAX_LENGTH}
                error={fieldError("updatePageUrl")}
              />
            </div>

            {/* The test button belongs to the test form below. Its words keep the button's own color: a Capsomer status inside a button measured 4.18:1 in dark. The live region repeats the outcome so it is announced. */}
            <div>
              <Button type="submit" form={TEST_FORM_ID} pending={pendingAction === "test-email"}>
                {pendingAction === "test-email" ? TEST_SENDING : (outcome ?? TEST_IDLE)}
              </Button>
              <span role="status" className="cap-sr-only">
                {outcome ?? ""}
              </span>
            </div>
          </div>
        </section>

        {/* The result beside the button; the live region is on the page from the start. */}
        <SaveBar
          pending={pendingAction === "sender"}
          saved={saveResult?.ok === true}
          error={barError}
        />
      </DemoForm>

      <SenderDomainCard
        available={loaderData.senderDomainAvailable}
        domain={loaderData.senderDomain}
        pending={pendingAction}
        error={result?.action.startsWith("domain-") ? result.error : undefined}
      />

      {/* The recovery emails card. */}
      <DemoForm method="post" className="fh-email-sequence">
        <input type="hidden" name="_action" value="features" />
        <h2 className="fh-mb-4 fh-semibold fh-text">Recovery</h2>
        <section className="cap-panel">
          <div className="cap-panel-body">
            <SwitchRow
              name="liveSendsEnabled"
              label={RECOVERY_SWITCH_LABEL}
              defaultChecked={loaderData.liveSendsEnabled}
            />
            <p className="fh-mb-3 fh-tiny fh-quiet">{RECOVERY_SWITCH_HELP}</p>
            <SwitchRow
              name="oneTimeEmailsEnabled"
              label={ONE_TIME_EMAILS_TOGGLE_LABEL}
              defaultChecked={loaderData.oneTimeEmailsEnabled}
            />
            <p className="fh-mb-3 fh-tiny fh-quiet">{ONE_TIME_EMAILS_HELP}</p>
            <SwitchRow
              name="winbackNotificationsEnabled"
              label={WINBACK_TOGGLE_LABEL}
              defaultChecked={loaderData.winbackNotificationsEnabled}
            />
            <p className="fh-mb-3 fh-tiny fh-quiet">{WINBACK_HELP}</p>
            <SwitchRow
              name="expiringCardNotificationsEnabled"
              label={EXPIRING_CARD_TOGGLE_LABEL}
              defaultChecked={loaderData.expiringCardNotificationsEnabled}
            />
          </div>
        </section>
        <SaveBar
          pending={pendingAction === "features"}
          saved={featuresResult?.ok === true}
          error={featuresResult && !featuresResult.ok ? SAVE_FAILED : null}
        />
      </DemoForm>

      {/* The test email's own form: nothing typed, only the intent. */}
      <DemoForm method="post" id={TEST_FORM_ID}>
        <input type="hidden" name="_action" value="test-email" />
      </DemoForm>
    </SettingsLayout>
  );
}
