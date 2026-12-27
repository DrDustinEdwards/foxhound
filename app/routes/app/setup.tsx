import { Alert, Banner } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { ButtonLink, Link } from "capsomer/react/link";
import { Panel } from "capsomer/react/panel";
import { useEffect } from "react";
import { data, Form, redirect, useFetcher, useNavigation } from "react-router";
import "capsomer/banner.css";
import "capsomer/button.css";
import "capsomer/link.css";
import "capsomer/panel.css";

import { ConsolePage } from "~/components/console-page";
import {
  AlertsField,
  FirstRuns,
  payments,
  type SetupData,
  WhatElse,
  WhatCustomersSee,
  WhatWeFound,
  WhatWillStart,
} from "~/components/setup-panels";
import { accountPost, accountScope } from "~/lib/auth/context";
import { RECOVERY_FEE_PERCENT } from "~/lib/billing/page";
import { RECOVERY_MATURITY_DAYS } from "~/lib/constants";
import { formatAmounts } from "~/lib/money/totals";
import { SETUP_PATH } from "~/lib/nav/paths";
import {
  getAccount,
  getPrimarySenderConnection,
  readRecoverySwitch,
} from "~/lib/settings/queries.server";
import { SAVE_FAILED } from "~/lib/settings/save-failed";
import {
  auditSinceConnecting,
  nextEvidenceDeadline,
  nextRuns,
  readNextPart,
  type SetupRead,
} from "~/lib/settings/setup-read.server";
import type { StartCheck } from "~/lib/settings/start-check.server";
import { startRecovery, type StartField } from "~/lib/settings/start-form.server";
import { appOnboardingUrl } from "~/lib/stripe-app/install";
import { noindexMeta } from "~/lib/seo/noindex";
import { errorMessage, logEvent, scrubText } from "@dustinedwards/site-runtime/log";

import type { Route } from "./+types/setup";

// /setup: what Foxhound found in the merchant's Stripe account, the email their customers will get, and the button that
// turns recovery on. The page reads Stripe itself on arrival, a part per request (settings/setup-read.server.ts).

export const handle = { page: "Recovery" };
export const meta = noindexMeta("Set Up Recovery - Foxhound");

export async function loader({ request, context }: Route.LoaderArgs) {
  const { auth, db, accountId } = accountScope(context);
  if (auth.isDemo) throw redirect("/recovery/dashboard");
  const connection = await getPrimarySenderConnection(db, accountId);
  if (!connection) throw redirect("/connect");
  const [account, recovery, audit, evidenceDue] = await Promise.all([
    getAccount(db, accountId),
    readRecoverySwitch(db, accountId),
    auditSinceConnecting(db, accountId, connection),
    nextEvidenceDeadline(db, accountId, new Date()),
  ]);
  const connected = new URL(request.url).searchParams.get("connected");
  return {
    accountName: account?.name ?? "",
    senderName: connection.senderName ?? "",
    replyToEmail: connection.replyToEmail ?? "",
    notificationEmail: account?.notificationEmail ?? "",
    expiringCardEmails: account?.expiringCardNotificationsEnabled ?? true,
    winbackEmails: account?.winbackNotificationsEnabled ?? true,
    next: recovery.off ? null : { ...(await nextRuns(db, accountId)), from: new Date() },
    state: !connection.livemode ? "test" : !recovery.off ? "on" : recovery.neverOn ? "new" : "off",
    historyRead: connection.historyReadAt !== null,
    // Just connected (routes/stripe-app/installed.tsx). Someone who came from the app in the Dashboard can go back to
    // it: it shows the account linked by now.
    justConnected: connected !== null,
    stripeUrl:
      connected === "stripe"
        ? appOnboardingUrl(connection.stripeUserId, connection.livemode)
        : null,
    audit,
    evidenceDue,
  } as const;
}

type ActionResult = { read: SetupRead } | { error: string; field?: StartField };

export async function action({ request, context }: Route.ActionArgs) {
  const { env, db, accountId, form, intent } = await accountPost(context, request);
  const connection = await getPrimarySenderConnection(db, accountId);
  if (!connection) throw redirect("/connect");
  if (intent === "read") {
    return data<ActionResult>({
      read: await readNextPart(env, db, accountId, connection, request),
    });
  }
  if (intent !== "start" || !connection.livemode) {
    return data<ActionResult>({ error: "Unknown setup action." }, { status: 400 });
  }
  let result: Awaited<ReturnType<typeof startRecovery>>;
  try {
    result = await startRecovery(env, db, accountId, {
      senderName: form.get("senderName"),
      replyToEmail: form.get("replyToEmail"),
      notificationEmail: form.get("notificationEmail"),
    });
  } catch (err) {
    logEvent(
      "recovery_start_failed",
      { accountId, error: scrubText(errorMessage(err)) },
      { level: "error" },
    );
    return data<ActionResult>({ error: SAVE_FAILED }, { status: 500 });
  }
  if (!result.ok) {
    return data<ActionResult>({ error: result.error, field: result.field }, { status: 400 });
  }
  // The passkey is offered now, once, and comes back here (routes/auth/passkey-offer.tsx).
  throw redirect(`/passkey?next=${SETUP_PATH}`);
}

/** Asks for the next part until `wanted` is all in or a read fails. */
function useSetupRead(wanted: boolean) {
  const { data: answer, submit, state } = useFetcher<typeof action>({ key: "setup-read" });
  const read = answer && "read" in answer ? answer.read : null;
  const failed = (read && !read.done && read.failed) || null;
  const check = read?.done ? read.check : null;
  const readNext = () => void submit({ intent: "read" }, { method: "post" });
  const due = wanted && state === "idle" && !failed && !check;
  useEffect(() => {
    if (due) void submit({ intent: "read" }, { method: "post" });
  }, [due, submit]);
  return { check, failed, reading: state !== "idle", readNext };
}

function StartForm({
  saved,
  check,
  failed,
  counting,
  refusal,
}: {
  saved: SetupData;
  check: StartCheck | null;
  failed: string | null;
  counting: boolean;
  refusal: { error: string; field?: StartField } | null;
}) {
  const starting = useNavigation().formData?.get("intent") === "start";
  const fieldError = (field: StartField) => (refusal?.field === field ? refusal.error : undefined);
  return (
    <Form method="post" className="cap-stack" data-gap="6">
      <input type="hidden" name="intent" value="start" />
      <WhatCustomersSee saved={saved} emails={check && check.emails} error={fieldError} />
      <Panel title="Turn It On">
        {saved.state === "off" ? (
          <p className="fh-body fh-text">Foxhound continues with the steps still to come.</p>
        ) : check ? (
          <WhatWillStart check={check} />
        ) : (
          <p role="status" className="fh-small fh-soft">
            {failed
              ? "Foxhound could not count what would start."
              : "Counting the payments that would start."}
          </p>
        )}
        <WhatElse saved={saved} />
        <AlertsField saved={saved} error={fieldError("notificationEmail")} />
        <p className="fh-mt-5 fh-small fh-soft">
          Nothing to pay now. {RECOVERY_FEE_PERCENT}% of what Foxhound recovers, billed after you
          have held the money for {RECOVERY_MATURITY_DAYS} days.
        </p>
        {refusal && !refusal.field ? <Alert tone="crit">{refusal.error}</Alert> : null}
        <div className="cap-cluster fh-mt-5" data-gap="4">
          <Button
            type="submit"
            variant="primary"
            pending={starting}
            pendingLabel="Starting…"
            disabledReason={counting ? "Counting what would start" : undefined}
          >
            Start recovering
          </Button>
          <ButtonLink to="/console">Not yet</ButtonLink>
        </div>
      </Panel>
    </Form>
  );
}

export default function Setup({ loaderData, actionData }: Route.ComponentProps) {
  const { state, justConnected, stripeUrl, next, audit, evidenceDue, historyRead } = loaderData;
  const { check, failed, reading, readNext } = useSetupRead(
    state === "new" || !historyRead || !audit,
  );

  return (
    <ConsolePage title={state === "on" ? "Recovery Is On" : "Set Up Recovery"}>
      <div className="cap-stack" data-gap="6">
        {state === "on" ? (
          <Banner
            tone="ok"
            actions={
              <ButtonLink to="/recovery/payments" size="sm">
                See your payments
              </ButtonLink>
            }
          >
            Foxhound retries cards and emails customers when a payment fails. Turn it off in{" "}
            <Link to="/settings/email">Settings</Link>.
          </Banner>
        ) : null}
        {state === "on" && next && (next.emailAt || next.retryAt) ? (
          <Panel title="What Happens Next">
            <p className="fh-title fh-medium fh-text">
              {payments(next.count)}, {formatAmounts(next.totals)} in recovery
            </p>
            <ul className="fh-mt-2 fh-small fh-soft">
              <FirstRuns
                label="Next"
                emailAt={next.emailAt}
                retryAt={next.retryAt}
                from={next.from}
              />
            </ul>
          </Panel>
        ) : null}
        {state === "test" ? (
          <Banner tone="neutral" title="This is a test account">
            Foxhound retries test cards here and never emails a customer.
          </Banner>
        ) : null}
        {justConnected ? (
          <Banner
            tone="ok"
            actions={
              stripeUrl ? (
                <ButtonLink href={stripeUrl} size="sm">
                  Return to Stripe
                </ButtonLink>
              ) : undefined
            }
          >
            Your Stripe account is connected.
          </Banner>
        ) : null}
        <WhatWeFound {...{ audit, evidenceDue, historyRead, failed, reading, readNext }} />
        {state === "new" || state === "off" ? (
          <StartForm
            saved={loaderData}
            check={check}
            failed={failed}
            counting={state === "new" && reading && !check}
            refusal={actionData && "error" in actionData ? actionData : null}
          />
        ) : null}
      </div>
    </ConsolePage>
  );
}
