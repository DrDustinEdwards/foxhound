import type { DeclineCategory } from "~/lib/constants";
import { DeclineMark } from "~/components/decline-mark";
import { StepTrack } from "~/components/receipt";
import { DECLINE_CATEGORY_LABELS } from "~/lib/recovery/labels";
import { isRetryStep, RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";

// Every decline type's schedule on one time axis, read from the engine's own schedules: a line in the type's color, a filled dot for a card retry and an open ring for an email. Each row also says its schedule in words for a screen reader; the drawing is hidden from it.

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
}: {
  category: DeclineCategory;
  hours?: number[];
  wonAtHours?: number | null;
}) {
  const steps = RECOVERY_SCHEDULES[category];
  const first = steps[0]?.offsetHours ?? 0;
  const last = steps.at(-1)?.offsetHours ?? 0;
  return (
    <StepTrack
      category={category}
      cells={(hours ?? steps.map((s) => s.offsetHours)).map((h) => {
        const step = steps.find((s) => s.offsetHours === h);
        return {
          line: first !== last && h >= first && h <= last,
          step: step ? (isRetryStep(step.stepType) ? "retry" : "email") : undefined,
          won: wonAtHours === h,
          after: wonAtHours != null && h > wonAtHours,
        };
      })}
    />
  );
}

export function ScheduleChart() {
  return (
    <div className="fh-sched">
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
                <DeclineMark category={category}>{DECLINE_CATEGORY_LABELS[category]}</DeclineMark>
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
              <ScheduleTrack category={category} hours={HOURS} />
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
      </p>
    </div>
  );
}
