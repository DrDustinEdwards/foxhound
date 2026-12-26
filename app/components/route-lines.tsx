import { useEffect, useRef } from "react";

import { formatMoney } from "@dustinedwards/site-runtime/money";

import { DISPUTE_FEE_PERCENT, RECOVERY_FEE_PERCENT } from "~/lib/billing/page";
import type { DeclineCategory } from "~/lib/constants";
import { DECLINE_CATEGORY_LABELS } from "~/lib/recovery/labels";
import { showStop } from "~/lib/marketing/route-stop";
import { isRetryStep, ONE_TIME_SCHEDULE, RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";

import "~/route-lines.css";

// The home page's two route drawings, both read from the engine's own schedules. The schedule chart puts every decline type on
// one time axis: a line in the type's color, a filled dot for a card retry and an open ring for an email. The payment line follows
// one sample payment along its type's line to the step that got it paid. Each says its steps in words for a screen reader; the
// drawings are hidden from it.

const CATEGORIES = Object.keys(RECOVERY_SCHEDULES) as DeclineCategory[];
const HOURS = [
  ...new Set(CATEGORIES.flatMap((c) => RECOVERY_SCHEDULES[c].map((s) => s.offsetHours))),
].sort((a, b) => a - b);

const LETTER: Record<DeclineCategory, string> = {
  soft: "S",
  network: "N",
  expired: "E",
  fraud: "F",
  revoked: "R",
  unknown: "U",
};

// Why each type's schedule looks the way it does, as the Recovery docs explain it (lib/marketing/docs-recovery.ts).
const WHY: Record<DeclineCategory, string> = {
  soft: "Retried first. The card may work later.",
  network: "Retried twice before any email.",
  expired: "Emails go first. A retry fails until the card changes.",
  fraud: "Never retried. The emails ask the customer to act.",
  revoked: "One email. The customer told the bank to stop the charges.",
  unknown: "No retry on a code Foxhound has not classified.",
};

const tick = (hours: number) => (hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`);
const spoken = (hours: number) =>
  hours < 24 ? `${hours} ${hours === 1 ? "hour" : "hours"}` : `day ${Math.round(hours / 24)}`;
const stepWord = (stepType: string) => (isRetryStep(stepType) ? "card retry" : "email");

/** The decline type's mark: a disc in its color with its letter, then its name, so color is never the only cue. */
function DeclineMark({ category }: { category: DeclineCategory }) {
  return (
    <span className="fh-decline">
      <b aria-hidden="true">{LETTER[category]}</b>
      {DECLINE_CATEGORY_LABELS[category]}
    </span>
  );
}

/** One type's steps over the hours given. With wonAtHours, the payment was paid at that step and the later steps never ran. */
function Track({
  category,
  hours,
  wonAtHours,
}: {
  category: DeclineCategory;
  hours: number[];
  wonAtHours?: number;
}) {
  const steps = RECOVERY_SCHEDULES[category];
  const first = hours.indexOf(steps[0]?.offsetHours ?? -1);
  const last = hours.indexOf(steps.at(-1)?.offsetHours ?? -1);
  return (
    <span className="fh-route-track" aria-hidden="true">
      {hours.map((h, i) => {
        const step = steps.find((s) => s.offsetHours === h);
        const on = first !== last && i >= first && i <= last;
        return (
          <span
            key={h}
            data-seg={!on ? undefined : i === first ? "start" : i === last ? "end" : "thru"}
            data-won={wonAtHours === h ? "" : undefined}
            data-after={wonAtHours !== undefined && h > wonAtHours ? "" : undefined}
          >
            {step ? (
              <i
                data-step={isRetryStep(step.stepType) ? "retry" : "email"}
                data-tip={`${spoken(h)}: ${stepWord(step.stepType)}`}
              />
            ) : null}
          </span>
        );
      })}
    </span>
  );
}

export function ScheduleChart() {
  // A tap opens a stop's label, a pointer's extra on a drawing whose steps are already said in words; the route-stops
  // island does the same on a page that does not hydrate.
  const chart = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = chart.current;
    if (!el) return;
    const tap = (event: Event) => showStop(el, event.target);
    el.addEventListener("click", tap);
    return () => el.removeEventListener("click", tap);
  }, []);
  return (
    <div ref={chart} className="fh-route" data-island="route-stops">
      <p className="fh-route-key fh-caption fh-quiet">
        <span>
          <i data-step="retry" aria-hidden="true" /> Card retry
        </span>
        <span>
          <i data-step="email" aria-hidden="true" /> Email to the customer
        </span>
      </p>
      <div className="fh-route-row fh-route-head" aria-hidden="true">
        <span />
        <span className="fh-route-track fh-mono fh-medium fh-soft">
          {HOURS.map((h) => (
            <span key={h}>{tick(h)}</span>
          ))}
        </span>
      </div>
      <ul role="list">
        {CATEGORIES.map((category) => (
          <li key={category} className="fh-route-row" data-decline={category}>
            <span className="fh-small">
              <DeclineMark category={category} />
              <span className="cap-sr-only">
                :{" "}
                {RECOVERY_SCHEDULES[category]
                  .map((s) => `${stepWord(s.stepType)} at ${spoken(s.offsetHours)}`)
                  .join(", ")}
                .
              </span>
              <span className="fh-route-why fh-caption fh-soft">{WHY[category]}</span>
            </span>
            <Track category={category} hours={HOURS} />
          </li>
        ))}
      </ul>
    </div>
  );
}

// The sample payment: a soft decline paid by its second card retry.
const SAMPLE_CATEGORY: DeclineCategory = "soft";
const SAMPLE_CENTS = 14_900;
const SAMPLE_STEPS = RECOVERY_SCHEDULES[SAMPLE_CATEGORY];
const SAMPLE_WON = SAMPLE_STEPS.filter((s) => isRetryStep(s.stepType))[1] ?? SAMPLE_STEPS[0];
const usd = (cents: number) => formatMoney(cents, "usd");

interface LineRow {
  step: "retry" | "email";
  what: string;
  when?: string;
  result: string;
  won?: boolean;
}

/** One sample followed down its line to the step that got the money back, then the money split three ways. */
function SampleLine({
  rows,
  cents,
  feePercent,
  dispute,
}: {
  rows: LineRow[];
  cents: number;
  feePercent: number;
  dispute?: boolean;
}) {
  const fee = Math.round((cents * feePercent) / 100);
  return (
    <div
      className="fh-route fh-route-pay"
      data-decline={dispute ? undefined : SAMPLE_CATEGORY}
      data-dispute={dispute ? "" : undefined}
    >
      <ol role="list" className="fh-route-steps">
        {rows.map((r) => (
          <li key={r.what + (r.when ?? "")} data-won={r.won ? "" : undefined}>
            <i data-step={r.step} aria-hidden="true" />
            <span className="fh-copy">
              {r.what}
              {r.when ? <span className="fh-mono fh-caption fh-soft"> at {r.when}</span> : null}
            </span>
            <span className={`fh-mono fh-caption ${r.won ? "fh-semibold fh-success" : "fh-soft"}`}>
              {r.result}
            </span>
          </li>
        ))}
      </ol>
      <dl className="fh-route-totals">
        <div>
          <dt>{dispute ? "Won back" : "Recovered"}</dt>
          <dd>{usd(cents)}</dd>
        </div>
        <div>
          <dt>Foxhound fee ({feePercent}%)</dt>
          <dd>{usd(fee)}</dd>
        </div>
        <div>
          <dt>You keep</dt>
          <dd className="fh-success">{usd(cents - fee)}</dd>
        </div>
      </dl>
    </div>
  );
}

export function PaymentLine() {
  const ran = SAMPLE_STEPS.filter((s) => s.offsetHours <= SAMPLE_WON.offsetHours);
  return (
    <SampleLine
      cents={SAMPLE_CENTS}
      feePercent={RECOVERY_FEE_PERCENT}
      rows={[
        {
          step: "retry",
          what: `A sample ${usd(SAMPLE_CENTS)} payment fails`,
          result: "Insufficient funds",
        },
        ...ran.map((s): LineRow => {
          const won = s === SAMPLE_WON;
          const retry = isRetryStep(s.stepType);
          return {
            step: retry ? "retry" : "email",
            what: retry ? "Card retry" : "Email to the customer",
            when: spoken(s.offsetHours),
            result: won ? "Paid" : retry ? "Declined" : "Sent",
            won,
          };
        }),
      ]}
    />
  );
}

// The sample one-time payment: a Checkout payment paid from its second email. No card retry: a one-time payment gets emails only.
const ONE_TIME_CENTS = 7_900;

export function OneTimeLine() {
  const ran = ONE_TIME_SCHEDULE.slice(0, 2);
  return (
    <SampleLine
      cents={ONE_TIME_CENTS}
      feePercent={RECOVERY_FEE_PERCENT}
      rows={[
        {
          step: "retry",
          what: `A sample ${usd(ONE_TIME_CENTS)} Checkout payment fails`,
          result: "Card declined",
        },
        ...ran.map((s, i): LineRow => {
          const won = i === ran.length - 1;
          return {
            step: "email",
            what: "Email to the customer",
            when: spoken(s.offsetHours),
            result: won ? "Paid" : "Sent",
            won,
          };
        }),
      ]}
    />
  );
}

// The sample dispute: the same one the Stripe panel above shows, followed to a win. The results are the dispute states' own labels (lib/disputes/labels.ts).
const DISPUTE_CENTS = 12_900;

export function DisputeLine() {
  return (
    <SampleLine
      dispute
      cents={DISPUTE_CENTS}
      feePercent={DISPUTE_FEE_PERCENT}
      rows={[
        {
          step: "retry",
          what: `A customer disputes a sample ${usd(DISPUTE_CENTS)} charge`,
          result: "Product not received",
        },
        { step: "email", what: "Foxhound drafts the response", result: "Pending review" },
        { step: "retry", what: "You approve it", result: "Submitted" },
        { step: "retry", what: "The bank decides", result: "Won", won: true },
      ]}
    />
  );
}
