import { Icon, iconArrowRight, iconCheck, iconShield } from "capsomer/react/icons";
import { relative, toMs } from "capsomer/behavior/time";
import { useId } from "react";

import { data, useFetcher, useNavigation, useRouteLoaderData } from "react-router";
import { Link } from "capsomer/react/link";
import { Banner } from "capsomer/react/banner";
import { Panel } from "capsomer/react/panel";
import { CopyButton } from "capsomer/react/copy";
import { Pill } from "capsomer/react/status";
import { useShownFor } from "capsomer/react/hooks";
import "capsomer/banner.css";
import "capsomer/button.css";
import "capsomer/copy.css";
import "capsomer/disclosure.css";
import "capsomer/field.css";
import "capsomer/panel.css";
import "capsomer/status.css";
import "capsomer/link.css";
import "~/site-header.css";

import { accountPost, accountScope } from "~/lib/auth/context";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import {
  ACTION_LABELS,
  ACTION_SUCCESS_CLEAR_MS,
  BACK_LINK_DEMO,
  BACK_LINK_REAL,
  MANUAL_ACTIONS,
  NOTE_SAVED_CLEAR_MS,
  isNotice,
  actionSuccessNotice,
  isDetailActionIntent,
  recoveredViaWords,
  visibleActionResult,
} from "~/lib/recovery/payment-detail";
import { heldReason } from "~/lib/recovery/held-reason.server";
import { readRecoverySwitch } from "~/lib/settings/queries.server";
import { paymentStepLabel } from "~/lib/recovery/payments-list.server";
import { lastResendableEmailStep, nextPendingStep } from "~/lib/recovery/step-state";
import { getFailedPaymentDetail } from "~/lib/recovery/queries.server";
import { dispatchManualAction, moneyWriteCommit } from "~/lib/recovery/manual-actions.server";
import { resendDepsFor, triggerDepsFor } from "~/lib/recovery/manual-action-deps.server";
import { sanitizeEmailPreviewHtml } from "~/lib/recovery/email-preview.server";
import { recommendOneCustomer } from "~/lib/intelligence/recommendations.server";
import { RecommendationBanner } from "~/components/recommendation-banner";
import {
  FAILED_PAYMENT_STATUS_ACTIVE,
  RECOVERY_SWITCH_LABEL,
  type AttributionKind,
} from "~/lib/constants";
import type { loader as appShellLoader } from "~/layouts/app-shell";

import type { Route } from "./+types/detail";
import {
  PaymentActionBar,
  PaymentFactPanels,
  PaymentTiles,
  OutcomePanel,
} from "~/components/payment-detail-parts";
import { NO_CUSTOMER_EMAIL, customerLine, paymentKindLabel } from "~/lib/recovery/payment-kind";
import { RecoveryTimeline } from "~/components/payment-timeline";
import { FailedPaymentStatusPill } from "~/components/failed-payment-status-pill";
import { noindexMeta } from "~/lib/seo/noindex";
import { appOrigin } from "~/lib/app-origin";
import { signCardUpdateToken } from "~/lib/card-update/token";
import { CARD_UPDATE_PATH } from "~/lib/email/constants";
import { errorMessage, scrubText } from "@dustinedwards/site-runtime/log";

export const meta = noindexMeta("Payment Detail - Foxhound");

export async function loader({ context, params }: Route.LoaderArgs) {
  const { env, auth, db, accountId } = accountScope(context);
  const detail = await getFailedPaymentDetail(db, accountId, params.id);
  if (!detail) throw new Response("Not Found", { status: 404 });
  const category = detail.failedPayment.declineCategory;
  // The same selectors the server dispatcher gates on (step-state.ts), so buttons offered and POSTs accepted cannot drift.
  const next = nextPendingStep(detail.steps);
  const nextStepLabel = next ? paymentStepLabel(category, next.stepType) : null;
  const canResend = lastResendableEmailStep(detail.steps) !== null;
  // Sanitized SERVER-SIDE; only the sanitized body is sent. Ordered by scheduled time, since a resend has no step number.
  const steps = [...detail.steps]
    .sort(
      (a, b) =>
        a.scheduledAt.getTime() - b.scheduledAt.getTime() ||
        (a.stepNumber ?? 0) - (b.stepNumber ?? 0),
    )
    .map(({ aiBodyHtml, ...step }) => ({
      ...step,
      label: paymentStepLabel(category, step.stepType),
      previewHtml: aiBodyHtml ? sanitizeEmailPreviewHtml(aiBodyHtml) : null,
    }));
  const nowMs = Date.now();
  // A read failure only drops the banner. A guest has no customer to recommend for.
  const prediction = detail.failedPayment.stripeCustomerId
    ? await recommendOneCustomer(db, accountId, detail.failedPayment.stripeCustomerId, nowMs).catch(
        () => null,
      )
    : null;
  // For the merchant to send by hand: a test account mails no one, so this is the only way to that page there. Never
  // for an admin viewing as the merchant: the link is a working credential for the customer's card page.
  const customerLink =
    detail.failedPayment.status === "active" && !auth.isDemo && !auth.viewingAs
      ? `${appOrigin(env)}${CARD_UPDATE_PATH}/${await signCardUpdateToken(env, {
          failedPaymentId: detail.failedPayment.id,
          accountId,
        })}`
      : null;
  const { neverOn } = await readRecoverySwitch(db, accountId);
  const heldNote = heldReason(detail.failedPayment, detail.steps, neverOn);
  return {
    ...detail,
    steps,
    nextStepLabel,
    nextStepId: next?.id ?? null,
    canResend,
    nowMs,
    prediction,
    customerLink,
    heldNote,
  };
}

export async function action({ context, params, request }: Route.ActionArgs) {
  const { env, db, accountId, form } = await accountPost(context, request);
  const intent = form.get("intent");

  // accountId is the session's, never the form's.
  let outcome: Awaited<ReturnType<typeof dispatchManualAction>>;
  try {
    outcome = await dispatchManualAction({
      db,
      accountId,
      failedPaymentId: params.id,
      intent,
      note: form.get("note"),
      step: form.get("step"),
      token: form.get("token"),
      commit: moneyWriteCommit(env),
      trigger: triggerDepsFor(env, db),
      resend: resendDepsFor(env),
    });
  } catch (err) {
    // The whole error goes to the log, never to the page.
    console.error("payment detail action failed", scrubText(errorMessage(err)));
    const error = isDetailActionIntent(intent)
      ? `${ACTION_LABELS[intent]} failed`
      : intent === "note"
        ? "Failed to save note"
        : "Action failed";
    return data({ error, intent: typeof intent === "string" ? intent : null }, { status: 500 });
  }

  if (outcome.ok) {
    if (outcome.intent === "note")
      return data({ notice: "Note saved", intent: "note" }, { status: 200 });
    return data(
      {
        notice: actionSuccessNotice(
          outcome.intent,
          outcome.intent === "trigger"
            ? { action: outcome.action, result: outcome.result }
            : undefined,
        ),
        intent: outcome.intent,
      },
      { status: 200 },
    );
  }

  // The default is exhaustive, so a new reason is a compile error instead of a string a merchant reads.
  switch (outcome.reason) {
    case "not_found":
      throw new Response("Not Found", { status: 404 });
    case "not_active":
      return data({ error: "Payment is not active" }, { status: 400 });
    case "no_pending_step":
      return data({ error: "No pending steps" }, { status: 400 });
    case "step_changed":
      return data(
        { error: "That step has already run. The button now shows the next one." },
        { status: 409 },
      );
    case "no_email_to_resend":
      return data({ error: "No email to resend" }, { status: 400 });
    case "link_expired":
      return data(
        {
          error:
            "That email is more than 30 days old, so its link no longer works. Nothing was sent.",
        },
        { status: 409 },
      );
    case "retry_skipped":
      return data(
        { error: "The retry was skipped, so nothing was charged. The timeline shows why." },
        { status: 409 },
      );
    case "unknown_step_type":
      return data({ error: "Unknown step type" }, { status: 400 });
    case "processing_paused":
      // Executing a step is processing, so a paused or braked account refuses as the cron would.
      return data(
        {
          error: "Recovery is stopped: processing is paused, or your Foxhound bill is overdue.",
        },
        { status: 409 },
      );
    case "customer_unsubscribed":
      return data({ error: "Customer has unsubscribed from emails" }, { status: 409 });
    case "live_sends_disabled":
      // Nothing was mailed or charged, so not a silent success.
      return data(
        { error: `"${RECOVERY_SWITCH_LABEL}" is off. Turn it on in Settings > Email.` },
        { status: 409 },
      );
    case "resend_failed":
      return data(
        {
          error: `Failed to resend${outcome.detail ? `: ${outcome.detail}` : ""}`,
        },
        { status: 500 },
      );
    case "resend_logged_failed":
      // The mail IS gone; only the timeline row failed. Reporting a plain failure
      // would contradict the customer's inbox and invite a second send.
      return data(
        {
          error:
            "The email was resent, but recording it on the timeline failed. Do not resend again.",
        },
        { status: 500 },
      );
    case "send_retrying":
      return data(
        { error: "Email send failed temporarily; it will retry automatically" },
        { status: 503 },
      );
    case "step_failed":
      return data(
        { error: `Step failed${outcome.result ? `: ${outcome.result}` : ""}` },
        { status: 502 },
      );
    case "already_resolved":
      // Telling the merchant a resolved payment was just acted on would be untrue.
      return data(
        {
          notice:
            outcome.intent === "cancel"
              ? "This payment was already resolved, so nothing was stopped."
              : "This payment was already recorded as recovered.",
          intent: outcome.intent,
        },
        { status: 200 },
      );
    case "write_failed":
      return data(
        {
          error:
            outcome.intent === "note"
              ? "Failed to save note"
              : outcome.intent === "mark_recovered"
                ? "Could not mark this payment recovered. Please try again."
                : "Could not stop recovery. Please try again.",
          intent: outcome.intent,
        },
        { status: 500 },
      );
    case "unknown_intent":
      // Reachable only by a hand-crafted POST.
      return data({ error: "Unrecognized action." }, { status: 400 });
    default: {
      const exhaustive: never = outcome;
      return exhaustive;
    }
  }
}

export default function PaymentDetail({ loaderData, actionData }: Route.ComponentProps) {
  const {
    failedPayment,
    steps,
    recovery,
    previousFailures,
    estimatedLtvCents,
    openDisputes,
    nextStepLabel,
    nextStepId,
    customerLink,
    canResend,
    nowMs,
    prediction,
    livemode,
    heldNote,
  } = loaderData;
  const shell = useRouteLoaderData<typeof appShellLoader>("app-shell");
  const isDemo = Boolean(shell?.isDemo);
  const backLink = isDemo ? BACK_LINK_DEMO : BACK_LINK_REAL;
  const demoReasonId = useId();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";
  const pressedIntent = navigation.formData?.get("intent") ?? null;

  const [shownActionData] = useShownFor(actionData, ACTION_SUCCESS_CLEAR_MS, isNotice);
  const actionResult = visibleActionResult({
    actionData: shownActionData,
    pendingIntent: pressedIntent,
  });

  const noteFetcher = useFetcher<typeof action>();
  const noteSaving = noteFetcher.state !== "idle";
  const noteResult = noteFetcher.data;
  const [shownNote] = useShownFor(noteResult, NOTE_SAVED_CLEAR_MS, isNotice);
  const noteSaved = Boolean(shownNote && isNotice(shownNote));
  const noteError = noteResult && "error" in noteResult;

  const actionsVisible = failedPayment.status === FAILED_PAYMENT_STATUS_ACTIVE;
  const visibleActions = MANUAL_ACTIONS.filter(
    (a) => a.needs === null || (a.needs === "nextStep" ? nextStepLabel !== null : canResend),
  ).map((a) => ({
    ...a,
    label: a.intent === "trigger" ? `Trigger ${nextStepLabel} now` : a.label,
    hidden: (a.intent === "trigger" && nextStepId
      ? { step: nextStepId }
      : a.intent === "resend"
        ? { token: String(nowMs) }
        : {}) as Record<string, string>,
  }));

  return (
    <div className="fh-payment">
      <header className="fh-payment-header">
        <Link to={backLink.href} className="fh-payment-back fh-small fh-quiet">
          &larr; {backLink.label}
        </Link>
        <div className="fh-payment-top">
          <div className="cap-shrink">
            <div className="cap-cluster fh-mb-2" data-gap="3">
              <h1 className="fh-title fh-medium fh-text">
                {customerLine(failedPayment.customerName, failedPayment.customerEmail)}
              </h1>
              {openDisputes.length > 0 ? (
                <Pill variant="outline" href={`/disputes/${openDisputes[0].id}`}>
                  <Icon d={iconShield} className="fh-icon-12 fh-icon-fine" />
                  {openDisputes.length === 1
                    ? "1 open dispute"
                    : `${openDisputes.length} open disputes`}
                  <Icon d={iconArrowRight} className="fh-icon-12 fh-icon-fine" />
                </Pill>
              ) : null}
            </div>
            <div className="cap-cluster fh-small fh-quiet" data-gap="4">
              {/* Only when a name took the heading. */}
              {failedPayment.customerEmail === "" ? (
                <span>{NO_CUSTOMER_EMAIL}</span>
              ) : (
                <>
                  {failedPayment.customerName ? <span>{failedPayment.customerEmail}</span> : null}
                  <CopyButton text={failedPayment.customerEmail} size="xs">
                    Copy email
                  </CopyButton>
                </>
              )}
              {customerLink ? (
                <CopyButton text={customerLink} size="xs">
                  Copy the customer's payment link
                </CopyButton>
              ) : null}
              <span>&middot; {paymentKindLabel(failedPayment)}</span>
              {failedPayment.planName ? <span>&middot; {failedPayment.planName}</span> : null}
            </div>
            {heldNote ? <p className="fh-mt-2 fh-small fh-quiet">{heldNote}</p> : null}
          </div>
          <FailedPaymentStatusPill status={failedPayment.status} held={Boolean(heldNote)} />
        </div>
      </header>

      <RecommendationBanner prediction={prediction} surface="recovery" nowMs={nowMs} />

      {actionResult ? (
        <div className="fh-mb-5-5">
          <Banner tone={actionResult.tone}>{actionResult.message}</Banner>
        </div>
      ) : null}

      <PaymentActionBar
        isDemo={isDemo}
        actionsVisible={actionsVisible}
        visibleActions={visibleActions}
        busy={busy}
        pressedIntent={pressedIntent}
        demoReasonId={demoReasonId}
        failedPayment={failedPayment}
        livemode={livemode}
      />

      <PaymentTiles
        failedPayment={failedPayment}
        estimatedLtvCents={estimatedLtvCents}
        nowMs={nowMs}
      />

      <PaymentFactPanels
        failedPayment={failedPayment}
        steps={steps}
        recovery={recovery}
        previousFailures={previousFailures}
        nowMs={nowMs}
      />

      {recovery ? <OutcomePanel recovery={recovery} steps={steps} /> : null}

      <RecoveryTimeline
        steps={steps}
        nowMs={nowMs}
        settled={failedPayment.status !== "active"}
        held={Boolean(heldNote)}
      />

      {!isDemo ? (
        <div className="fh-mb-5-5">
          <Panel title="Internal Notes">
            <noteFetcher.Form method="post">
              <input type="hidden" name="intent" value="note" />
              <textarea
                name="note"
                className="cap-input"
                aria-label="Internal notes for this payment"
                defaultValue={failedPayment.notes ?? ""}
                placeholder="Add a note"
                rows={3}
              />
              <div className="cap-cluster fh-mt-4" data-gap="4">
                <button
                  type="submit"
                  className="cap-btn"
                  data-variant="primary"
                  aria-disabled={noteSaving ? true : undefined}
                  onClick={(e) => {
                    if (noteSaving) e.preventDefault();
                  }}
                >
                  {noteSaving ? "Saving..." : "Save note"}
                </button>
                <span role="status" className="fh-tiny">
                  {noteSaved ? (
                    <span className="fh-payment-saved fh-green">
                      Saved <Icon d={iconCheck} className="fh-icon-12 fh-icon-fine" />
                    </span>
                  ) : noteError ? (
                    <span className="fh-error">Could not save note. Please try again.</span>
                  ) : null}
                </span>
              </div>
            </noteFetcher.Form>
          </Panel>
        </div>
      ) : null}

      {failedPayment.status === "recovered" && recovery ? (
        <Banner
          tone="ok"
          title="Payment recovered"
          actions={
            <span className="fh-mono fh-title fh-bold">
              {formatMoney(recovery.amountCents, recovery.currency)}
            </span>
          }
        >
          {formatMoney(recovery.amountCents, recovery.currency)} recovered via{" "}
          {recoveredViaWords((recovery.attributionKind as AttributionKind) ?? "stripe_baseline")}{" "}
          &middot; {relative(toMs(recovery.recoveredAt), nowMs, "UTC")}
          {/* Billing stays on the gross amount above. */}
          {recovery.netAmountCents != null && recovery.netCurrency ? (
            <span className="fh-mt-2 fh-line fh-small fh-soft">
              Net after Stripe fees {formatMoney(recovery.netAmountCents, recovery.netCurrency)}
            </span>
          ) : null}
        </Banner>
      ) : null}
    </div>
  );
}
