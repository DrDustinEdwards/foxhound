import type { DeclineCategory } from "~/lib/constants";
import { DeclineMark } from "~/components/decline-mark";
import { StepTrack } from "~/components/receipt";
import { DECLINE_CATEGORY_LABELS } from "~/lib/recovery/labels";
import { isRetryStep, RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";

// Every decline type's schedule on one time axis, read from the engine's own schedules: a line in the type's color, a filled dot for a card retry and an open ring for an email. Each row also says its schedule in words for a screen reader; the drawing is hidden from it. On the home page it is also a picker: a row chooses its decline type for the email under it, each stop says what it is, and one stop is ringed as the step an example payment was recovered at.

const CATEGORIES = Object.keys(RECOVERY_SCHEDULES) as DeclineCategory[];
const HOURS = [
  ...new Set(CATEGORIES.flatMap((c) => RECOVERY_SCHEDULES[c].map((s) => s.offsetHours))),
].sort((a, b) => a - b);

const tick = (hours: number) => (hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`);
const spoken = (hours: number) =>
  hours < 24 ? `${hours} ${hours === 1 ? "hour" : "hours"}` : `day ${Math.round(hours / 24)}`;

/** One decline type's schedule as a line: a filled dot for a card retry and an open ring for an email, over the hours given (its own steps' hours when none are). With wonAtHours, the payment was recovered at that step: the steps after it are marked as never reached. Hidden from a screen reader; the caller says the schedule in words. */
export function ScheduleTrack({
  category,
  hours,
  wonAtHours,
  ringAtHours,
  tips,
}: {
  category: DeclineCategory;
  hours?: number[];
  wonAtHours?: number | null;
  /** The step to ring as an example recovery, with every step still drawn. */
  ringAtHours?: number | null;
  /** Each stop carries its words. */
  tips?: boolean;
}) {
  const steps = RECOVERY_SCHEDULES[category];
  const first = steps[0]?.offsetHours ?? 0;
  const last = steps.at(-1)?.offsetHours ?? 0;
  return (
    <StepTrack
      category={category}
      cells={(hours ?? steps.map((s) => s.offsetHours)).map((h) => {
        const step = steps.find((s) => s.offsetHours === h);
        const retry = step ? isRetryStep(step.stepType) : false;
        const ring = step !== undefined && ringAtHours === h;
        return {
          ring,
          tip:
            tips && step
              ? `${DECLINE_CATEGORY_LABELS[category]}, ${spoken(h)}: ${retry ? "card retry" : "email"}${ring ? ", paid (example)" : ""}`
              : undefined,
          line: first !== last && h >= first && h <= last,
          step: step ? (retry ? "retry" : "email") : undefined,
          won: wonAtHours === h,
          after: wonAtHours != null && h > wonAtHours,
        };
      })}
    />
  );
}

export function ScheduleChart({
  pick,
  ring,
}: {
  /** The id prefix of the decline type radios each row chooses (the home page's email picker). */
  pick?: string;
  /** The example recovery to ring: a decline type and the hour of the step that recovered it. */
  ring?: { category: DeclineCategory; hours: number | null };
} = {}) {
  return (
    <div className="fh-sched" data-map={pick ? "" : undefined}>
      <div className="fh-sched-row fh-sched-head" aria-hidden="true">
        <span />
        <span className="fh-sched-track fh-mono fh-quiet">
          {HOURS.map((h) => (
            <span key={h}>{tick(h)}</span>
          ))}
        </span>
      </div>
      <ul role="list">
        {CATEGORIES.map((category) => {
          const steps = RECOVERY_SCHEDULES[category];
          return (
            <li key={category} className="fh-sched-row" data-decline={category}>
              <span className="fh-small">
                {pick ? (
                  <label htmlFor={`${pick}${category}`}>
                    <DeclineMark category={category} />
                  </label>
                ) : (
                  <DeclineMark category={category} />
                )}
                <span className="cap-sr-only">
                  :{" "}
                  {steps
                    .map(
                      (s) =>
                        `${isRetryStep(s.stepType) ? "card retry" : "email"} at ${spoken(s.offsetHours)}`,
                    )
                    .join(", ")}
                  .
                </span>
              </span>
              <ScheduleTrack
                category={category}
                hours={HOURS}
                tips={pick !== undefined}
                ringAtHours={ring?.category === category ? ring.hours : undefined}
              />
            </li>
          );
        })}
      </ul>
      <p className="fh-sched-key fh-caption fh-quiet">
        <span data-decline="unknown">
          <i data-step="retry" aria-hidden="true" /> Card retry
        </span>
        <span data-decline="unknown">
          <i data-step="email" aria-hidden="true" /> Email to the customer
        </span>
        {ring ? (
          <span data-decline="unknown">
            <i data-step="retry" data-ring="" aria-hidden="true" /> The retry that got it paid
            (example)
          </span>
        ) : null}
      </p>
      {pick ? <p className="fh-sched-tip fh-small" data-sched-tip="" aria-live="polite" /> : null}
    </div>
  );
}
