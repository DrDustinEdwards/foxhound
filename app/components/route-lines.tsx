import { formatMoney } from "@dustinedwards/site-runtime/money";

import { RECOVERY_FEE_PERCENT } from "~/lib/billing/page";
import type { DeclineCategory } from "~/lib/constants";
import { DECLINE_CATEGORY_LABELS } from "~/lib/recovery/labels";
import { isRetryStep, RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";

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
  soft: "The card may work later, so it is retried first.",
  network: "A processing error, so the card is retried twice before any email.",
  expired: "A retry fails until the card changes, so emails go first.",
  fraud: "Never retried. The emails ask the customer to act.",
  revoked: "One email, then Foxhound stops.",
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
  return (
    <div className="fh-route">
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
const SAMPLE_FEE_CENTS = Math.round((SAMPLE_CENTS * RECOVERY_FEE_PERCENT) / 100);
const usd = (cents: number) => formatMoney(cents, "usd");

export function PaymentLine() {
  const ran = SAMPLE_STEPS.filter((s) => s.offsetHours <= SAMPLE_WON.offsetHours);
  return (
    <div className="fh-route fh-route-pay" data-decline={SAMPLE_CATEGORY}>
      <ol role="list" className="fh-route-steps">
        <li>
          <i data-step="retry" aria-hidden="true" />
          <span className="fh-copy">A sample {usd(SAMPLE_CENTS)} payment fails</span>
          <span className="fh-mono fh-caption fh-soft">Insufficient funds</span>
        </li>
        {ran.map((s) => {
          const won = s === SAMPLE_WON;
          const retry = isRetryStep(s.stepType);
          return (
            <li key={s.offsetHours} data-won={won ? "" : undefined}>
              <i data-step={retry ? "retry" : "email"} aria-hidden="true" />
              <span className="fh-copy">
                {retry ? "Card retry" : "Email to the customer"}
                <span className="fh-mono fh-caption fh-soft"> at {spoken(s.offsetHours)}</span>
              </span>
              <span className={`fh-mono fh-caption ${won ? "fh-semibold fh-success" : "fh-soft"}`}>
                {won ? "Paid" : retry ? "Declined" : "Sent"}
              </span>
            </li>
          );
        })}
      </ol>
      <dl className="fh-route-totals">
        <div>
          <dt>Recovered</dt>
          <dd>{usd(SAMPLE_CENTS)}</dd>
        </div>
        <div>
          <dt>Foxhound fee ({RECOVERY_FEE_PERCENT}%)</dt>
          <dd>{usd(SAMPLE_FEE_CENTS)}</dd>
        </div>
        <div>
          <dt>You keep</dt>
          <dd className="fh-success">{usd(SAMPLE_CENTS - SAMPLE_FEE_CENTS)}</dd>
        </div>
      </dl>
    </div>
  );
}
