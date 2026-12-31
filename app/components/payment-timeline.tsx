import { Icon, iconCheck, iconCircle, iconMail, iconReset } from "capsomer/react/icons";
import { formatDate, relative, toMs, until } from "capsomer/behavior/time";
import { useState } from "react";
import { Panel } from "capsomer/react/panel";
import { ExpandToggle } from "capsomer/react/disclosure";
import { Pill } from "capsomer/react/status";
import { markup } from "capsomer/behavior/trusted-html";
import { latestCleanClick } from "~/lib/recovery/attribution";
import { clickSuspectLabel, stepResultTone, type Tone } from "~/lib/recovery/labels";
import { PILL_TONE, stepResultWords } from "~/lib/recovery/payment-detail";
import { isEmailStep } from "~/lib/recovery/schedule";
import { EMAIL_COVERED, stepTookEffect } from "~/lib/recovery/step-state";
import type { loader } from "~/routes/app/recovery/payments/detail";

type Steps = Awaited<ReturnType<typeof loader>>["steps"];

export function RecoveryTimeline({
  steps,
  nowMs,
  settled,
  held,
}: {
  steps: Steps;
  nowMs: number;
  /** The payment is no longer open, so a step that has not run will not. */
  settled: boolean;
  /** Recovery has never been on, so a step that has not run has no date yet. */
  held: boolean;
}) {
  const [expandedStepId, setExpandedStepId] = useState<string | null>(null);
  const executedSteps = steps.filter((s) => s.executedAt !== null);
  return (
    <div className="fh-mb-5-5">
      <Panel
        title="Recovery Timeline"
        src={`${executedSteps.length} of ${steps.length} steps executed`}
        flush
      >
        {steps.length === 0 ? (
          <div className="fh-payment-empty fh-center">
            <p className="fh-small fh-quiet">No recovery steps scheduled</p>
          </div>
        ) : (
          <ol className="fh-py-3">
            {steps.map((step) => {
              const executed = step.executedAt !== null;
              const pending = !executed && step.result === null && !settled;
              const email = isEmailStep(step.stepType);
              // An email that carried this payment with another's is opened and clicked for both.
              const showEngagement =
                email && (stepTookEffect(step) || step.result === EMAIL_COVERED);
              const showExpander = executed && step.previewHtml !== null;
              const expanded = expandedStepId === step.id;
              const cleanClick = latestCleanClick(step);
              return (
                <li key={step.id} className="fh-payment-step">
                  <StepGlyph
                    executed={executed}
                    isEmail={email}
                    tone={stepResultTone(step.result)}
                  />
                  <div className="cap-grow">
                    <div className="fh-payment-step-top">
                      <div className="fh-payment-step-meta">
                        <span className="fh-small fh-medium fh-text">{step.label}</span>
                        <Pill tone={PILL_TONE[stepResultTone(step.result)]}>
                          {stepResultWords(step.result, executed, settled)}
                        </Pill>
                      </div>
                      <span className="fh-nowrap fh-mono fh-tiny fh-quiet">
                        {executed
                          ? relative(toMs(step.executedAt), nowMs, "UTC")
                          : pending && !held
                            ? until(toMs(step.scheduledAt), nowMs)
                            : ""}
                      </span>
                    </div>
                    {email && step.aiSubject ? (
                      <p className="fh-mb-2 fh-tiny fh-quiet">&quot;{step.aiSubject}&quot;</p>
                    ) : null}
                    <p className="fh-tiny fh-quiet">
                      {pending && held
                        ? "Starts when recovery is on"
                        : executed
                          ? `Executed ${formatDate(step.executedAt, { style: "medium" }) ?? ""}`
                          : `${pending ? "Scheduled" : "Was scheduled for"} ${formatDate(step.scheduledAt, { style: "medium" }) ?? ""}`}
                    </p>

                    {showEngagement || showExpander ? (
                      <div className="cap-cluster fh-mt-3" data-gap="5">
                        {showEngagement ? (
                          <>
                            <EngagementLine
                              ok={Boolean(step.openedAt)}
                              text={
                                step.openedAt
                                  ? `Opened ${relative(toMs(step.openedAt), nowMs, "UTC")}`
                                  : "Not opened"
                              }
                            />
                            {cleanClick || !step.clickedAt ? (
                              <EngagementLine
                                ok={cleanClick !== null}
                                text={
                                  cleanClick
                                    ? `Clicked ${relative(toMs(cleanClick), nowMs, "UTC")}`
                                    : "Not clicked"
                                }
                              />
                            ) : null}
                            {/* A suspect click is shown as what it is:
                                  something fetched the link, and it is not billed. */}
                            {step.clickedAt && step.clickSuspectReason ? (
                              <EngagementLine
                                ok={false}
                                text={`Clicked ${relative(toMs(step.clickedAt), nowMs, "UTC")}, not counted (${clickSuspectLabel(step.clickSuspectReason)})`}
                              />
                            ) : null}
                          </>
                        ) : null}
                        {showExpander ? (
                          <span className="fh-tiny">
                            <ExpandToggle
                              label="View email"
                              openLabel="Hide email"
                              open={expanded}
                              onToggle={() => setExpandedStepId(expanded ? null : step.id)}
                              controls={`step-email-${step.id}`}
                            />
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                    {step.previewHtml && expanded ? (
                      <div
                        id={`step-email-${step.id}`}
                        className="fh-box fh-payment-preview fh-small fh-text"
                        // Sanitized in the loader by sanitizeEmailPreviewHtml; the raw body never reaches the browser.
                        dangerouslySetInnerHTML={markup(step.previewHtml)}
                      />
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </Panel>
    </div>
  );
}

function EngagementLine({ ok, text }: { ok: boolean; text: string }) {
  return (
    <span data-gap="2" className={`cap-cluster fh-tiny ${ok ? "fh-green" : "fh-quiet"}`}>
      <Icon d={ok ? iconCheck : iconCircle} className="fh-icon-12 fh-icon-fine" />
      {text}
    </span>
  );
}

/** Tinted like the result chip beside it once executed, so the two agree. Capsomer has no timeline node. */
function StepGlyph({
  executed,
  isEmail,
  tone,
}: {
  executed: boolean;
  isEmail: boolean;
  tone: Tone;
}) {
  const skin = !executed
    ? "fh-payment-dot-pending"
    : tone === "success"
      ? "fh-payment-dot-success"
      : tone === "failure"
        ? "fh-payment-dot-failure"
        : "fh-payment-dot-neutral";
  return (
    <span className={`fh-payment-step-dot ${skin}`}>
      <Icon d={isEmail ? iconMail : iconReset} className="fh-icon-14 fh-icon-fine" />
    </span>
  );
}
