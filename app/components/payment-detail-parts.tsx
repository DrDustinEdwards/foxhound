import { formatShortMonth } from "~/lib/dates";
import { formatDate, relative, toMs } from "capsomer/behavior/time";
import { Form } from "react-router";
import { ButtonLink } from "capsomer/react/link";
import { Panel } from "capsomer/react/panel";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import {
  ATTRIBUTION_KIND_LABELS,
  RECOVERY_LIFECYCLE_LABELS,
  recoveryLifecycleStatus,
  recoveryLifecycleTone,
} from "~/lib/recovery/labels";
import { DEMO_DISABLED_REASON, statusValueClass } from "~/lib/recovery/payment-detail";
import { declineLabel } from "~/lib/dashboard/recovery-dashboard";
import { isEmailStep } from "~/lib/recovery/schedule";
import { stepTookEffect } from "~/lib/recovery/step-state";
import {
  NO_CUSTOMER_EMAIL,
  isOneTimePayment,
  paymentKindLabel,
  recoveryPlanWords,
  stripeCustomerUrl,
  stripePaymentIdLabel,
  stripePaymentLinkLabel,
  stripePaymentUrl,
} from "~/lib/recovery/payment-kind";
import type { AttributionKind } from "~/lib/constants";
import type { loader } from "~/routes/app/recovery/payments/detail";
import { DeclineMark, declineKey } from "~/components/decline-mark";
import { Receipt, StepTrack } from "~/components/receipt";

type Detail = Awaited<ReturnType<typeof loader>>;
type FailedPayment = Detail["failedPayment"];
type Steps = Detail["steps"];
type Recovery = Detail["recovery"];

export function PaymentActionBar({
  isDemo,
  actionsVisible,
  visibleActions,
  busy,
  pressedIntent,
  demoReasonId,
  failedPayment,
  livemode,
}: {
  isDemo: boolean;
  actionsVisible: boolean;
  visibleActions: { intent: string; label: string; variant: string }[];
  busy: boolean;
  pressedIntent: FormDataEntryValue | null;
  demoReasonId: string;
  failedPayment: FailedPayment;
  livemode: boolean;
}) {
  const customerUrl = stripeCustomerUrl(failedPayment.stripeCustomerId, livemode);
  // The demo shows every button but none acts: each keeps focus and points at the reason above.
  const demoDisabled = {
    type: "button",
    className: "cap-btn",
    "aria-disabled": true,
    "aria-describedby": demoReasonId,
  } as const;
  return (
    <div>
      {isDemo ? (
        // Capsomer's disabled buttons keep focus and say why in visible text (button.md).
        <p className="fh-payment-reason">
          <span className="cap-btn-reason" id={demoReasonId}>
            {DEMO_DISABLED_REASON}
          </span>
        </p>
      ) : null}
      {actionsVisible ? (
        <div className="fh-payment-chips">
          {visibleActions.map((a) => {
            const variant = a.variant === "default" ? undefined : a.variant;
            return isDemo ? (
              <button key={a.intent} {...demoDisabled} data-variant={variant}>
                {a.label}
              </button>
            ) : (
              <Form key={a.intent} method="post">
                <input type="hidden" name="intent" value={a.intent} />
                <button
                  type="submit"
                  className="cap-btn"
                  data-variant={variant}
                  aria-disabled={busy ? true : undefined}
                  onClick={(e) => {
                    if (busy) e.preventDefault();
                  }}
                >
                  {pressedIntent === a.intent ? "Working..." : a.label}
                </button>
              </Form>
            );
          })}
        </div>
      ) : null}

      <div className="fh-payment-chips">
        {isDemo ? (
          <>
            <button {...demoDisabled} data-size="sm">
              {stripePaymentLinkLabel(failedPayment.kind)}
            </button>
            {customerUrl ? (
              <button {...demoDisabled} data-size="sm">
                View customer in Stripe
              </button>
            ) : null}
          </>
        ) : (
          <>
            <ButtonLink size="sm" href={stripePaymentUrl(failedPayment, livemode)} away newTab>
              {stripePaymentLinkLabel(failedPayment.kind)}
            </ButtonLink>
            {customerUrl ? (
              <ButtonLink size="sm" href={customerUrl} away newTab>
                View customer in Stripe
              </ButtonLink>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

/** The payment's receipt, on a board: its decline, its steps as a line (the one that recovered it green, the ones that have not run dim), and its figures. A recovered payment leads with what came back, how, and when; a refunded or disputed one says so. */
export function PaymentReceipt({
  failedPayment,
  steps,
  recovery,
  estimatedLtvCents,
  nowMs,
}: {
  failedPayment: FailedPayment;
  steps: Steps;
  recovery: Recovery;
  estimatedLtvCents: Detail["estimatedLtvCents"];
  nowMs: number;
}) {
  const attributionKind = recovery?.attributionKind as AttributionKind | undefined;
  const creditedStep =
    recovery?.recoveredByStepId != null
      ? steps.find((s) => s.id === recovery.recoveredByStepId)
      : undefined;
  const lifecycle = recovery ? recoveryLifecycleStatus(recovery) : null;
  return (
    <div className="fh-mb-5-5">
      <Receipt
        data-decline={declineKey(failedPayment.declineCategory)}
        title={<DeclineMark category={failedPayment.declineCategory} />}
        reference={failedPayment.declineCode}
        track={
          steps.length > 0 ? (
            <StepTrack
              category={declineKey(failedPayment.declineCategory)}
              cells={steps.map((step) => ({
                line: steps.length > 1,
                step: isEmailStep(step.stepType) ? "email" : "retry",
                won: step.id === creditedStep?.id,
                after: step.executedAt === null,
              }))}
            />
          ) : undefined
        }
        totals={[
          ...(recovery
            ? [
                {
                  label: "Recovered",
                  value: formatMoney(recovery.amountCents, recovery.currency),
                  // Only once Stripe's balance transaction has been read. Billing stays on the gross amount.
                  sub:
                    recovery.netAmountCents != null && recovery.netCurrency
                      ? `${formatMoney(recovery.netAmountCents, recovery.netCurrency)} after Stripe fees`
                      : null,
                  good: recoveryLifecycleTone(recovery) === "success",
                },
                {
                  label: "Recovered by",
                  value: attributionKind
                    ? `${ATTRIBUTION_KIND_LABELS[attributionKind]}${attributionKind === "stripe_baseline" ? " - FREE" : ""}`
                    : "-",
                  sub: creditedStep ? `Credited to ${creditedStep.label}` : null,
                },
                {
                  label: "When",
                  value: relative(toMs(recovery.recoveredAt), nowMs, "UTC"),
                  sub: formatDate(recovery.recoveredAt, { style: "monthDay" }),
                },
              ]
            : []),
          {
            label: "Amount",
            value: formatMoney(failedPayment.amountCents, failedPayment.currency),
          },
          {
            label: "Detected",
            value: relative(toMs(failedPayment.detectedAt), nowMs, "UTC"),
            sub: formatDate(failedPayment.detectedAt, { style: "monthDay" }),
          },
          {
            label: "Customer age",
            value:
              failedPayment.customerAgeDays != null ? `${failedPayment.customerAgeDays}d` : "-",
            sub:
              estimatedLtvCents != null
                ? `~${formatMoney(Math.round(estimatedLtvCents), failedPayment.currency)} est. LTV`
                : null,
          },
        ]}
        note={
          lifecycle && lifecycle !== "recovered" ? (
            <span className="fh-error">{RECOVERY_LIFECYCLE_LABELS[lifecycle]}</span>
          ) : undefined
        }
      />
    </div>
  );
}

export function PaymentFactPanels({
  failedPayment,
  steps,
  recovery,
  previousFailures,
  nowMs,
}: {
  failedPayment: FailedPayment;
  steps: Steps;
  recovery: Recovery;
  previousFailures: Detail["previousFailures"];
  nowMs: number;
}) {
  const attributionKind = recovery?.attributionKind as AttributionKind | undefined;
  const emailSteps = steps.filter((s) => isEmailStep(s.stepType) && stepTookEffect(s));
  const openedEmails = emailSteps.filter((s) => s.openedAt);
  const clickedEmails = emailSteps.filter((s) => s.clickedAt);
  return (
    <div className="fh-payment-panels">
      <Panel title="Decline details">
        <dl>
          <DetailRow label="Category" value={declineLabel(failedPayment.declineCategory)} />
          {failedPayment.declineCode ? (
            <DetailRow label="Code" value={failedPayment.declineCode} mono />
          ) : null}
          <DetailRow label="Type" value={paymentKindLabel(failedPayment)} />
          <DetailRow label="Recovery" value={recoveryPlanWords(failedPayment.kind)} />
          <DetailRow
            label={stripePaymentIdLabel(failedPayment.kind)}
            value={failedPayment.stripeInvoiceId}
            mono
            small
          />
          {isOneTimePayment(failedPayment.kind) &&
          failedPayment.processorPaymentId &&
          failedPayment.processorPaymentId !== failedPayment.stripeInvoiceId ? (
            <DetailRow
              label="Paid by payment"
              value={failedPayment.processorPaymentId}
              mono
              small
            />
          ) : null}
          {failedPayment.stripeCustomerId ? (
            <DetailRow label="Customer ID" value={failedPayment.stripeCustomerId} mono small />
          ) : (
            <DetailRow label="Customer" value="Guest, no Stripe customer" />
          )}
          {failedPayment.customerSince ? (
            <DetailRow
              label="Customer since"
              value={formatShortMonth(failedPayment.customerSince)}
            />
          ) : null}
          {failedPayment.resolvedAt ? (
            <DetailRow
              label={failedPayment.status === "recovered" ? "Recovered" : "Resolved"}
              value={formatDate(failedPayment.resolvedAt, { style: "medium" }) ?? ""}
            />
          ) : null}
        </dl>
      </Panel>

      <Panel title="Email engagement">
        {emailSteps.length === 0 ? (
          <p className="fh-small fh-quiet">
            {failedPayment.customerEmail === "" ? `${NO_CUSTOMER_EMAIL}.` : "No emails sent yet"}
          </p>
        ) : (
          <dl>
            <DetailRow label="Emails sent" value={String(emailSteps.length)} />
            <DetailRow
              label="Opened"
              value={`${openedEmails.length} of ${emailSteps.length}`}
              valueClass={openedEmails.length > 0 ? "fh-green" : "fh-quiet"}
            />
            <DetailRow
              label="Clicked"
              value={`${clickedEmails.length} of ${emailSteps.length}`}
              valueClass={clickedEmails.length > 0 ? "fh-green" : "fh-quiet"}
            />
            {recovery ? (
              <DetailRow
                label="Recovery method"
                value={ATTRIBUTION_KIND_LABELS[attributionKind ?? "stripe_baseline"]}
                valueClass="fh-green"
              />
            ) : null}
          </dl>
        )}

        {previousFailures.length > 0 ? (
          <>
            <p className="fh-payment-links-title fh-tiny fh-medium fh-quiet">
              Previous failures ({previousFailures.length})
            </p>
            <ul>
              {previousFailures.map((p) => (
                <li key={p.id}>
                  <a href={`/recovery/payments/${p.id}`} className="fh-payment-link">
                    <span className="fh-tiny fh-quiet">
                      {relative(toMs(p.detectedAt), nowMs, "UTC")}
                    </span>
                    <span className="fh-payment-link-label">
                      <DeclineMark category={p.declineCategory} />
                      <span className={`fh-mono fh-tiny ${statusValueClass(p.status)}`}>
                        {formatMoney(p.amountCents, p.currency)}
                      </span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </Panel>
    </div>
  );
}

// Drawn only once a payment has an outcome (detail.tsx).
function DetailRow({
  label,
  value,
  mono,
  small,
  valueClass,
}: {
  label: string;
  value: string;
  mono?: boolean;
  small?: boolean;
  valueClass?: string;
}) {
  return (
    <div className="fh-payment-fact">
      <dt className="cap-keep fh-tiny fh-quiet">{label}</dt>
      <dd
        className={`fh-payment-fact-value fh-right ${small ? "fh-tiny" : "fh-small"} ${
          mono ? "fh-truncate fh-mono" : ""
        } ${valueClass ?? "fh-text"}`}
      >
        {value}
      </dd>
    </div>
  );
}
