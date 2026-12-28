import type { DeclineCategory } from "~/lib/constants";
import { isRetryStep, RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";

// The blog's picture for a featured payment recovery post with no cover: one failed payment forking into three
// decline types' schedules. A filled stop is a card retry, an open ring an email, as in components/route-lines.tsx.

const ROUTES: { category: DeclineCategory; y: number }[] = [
  { category: "soft", y: 79 },
  { category: "network", y: 158 },
  { category: "expired", y: 237 },
];
const ORIGIN_X = 18;
const ORIGIN_Y = 158;
const FORK_END = 96;
const LAST_STOP = 544;

// One column per send time, so the steps that share a day line up.
const HOURS = [
  ...new Set(ROUTES.flatMap((r) => RECOVERY_SCHEDULES[r.category].map((s) => s.offsetHours))),
].sort((a, b) => a - b);
const x = (hours: number) =>
  FORK_END + ((HOURS.indexOf(hours) + 1) * (LAST_STOP - FORK_END)) / HOURS.length;

export function BlogRecoveryFork() {
  return (
    <svg className="fh-blog-fork" viewBox="0 60 560 196" aria-hidden="true">
      {ROUTES.map(({ category, y }) => {
        const steps = RECOVERY_SCHEDULES[category];
        const end = x(steps.at(-1)?.offsetHours ?? 0);
        const bend = y === ORIGIN_Y ? "" : `C60 ${ORIGIN_Y} 52 ${y} ${FORK_END} ${y}`;
        return (
          <g key={category} data-decline={category}>
            <path d={`M${ORIGIN_X} ${ORIGIN_Y}${bend}H${end}`} />
            {steps.map((s) => {
              const retry = isRetryStep(s.stepType);
              return (
                <circle
                  key={s.offsetHours}
                  data-step={retry ? "retry" : "email"}
                  cx={x(s.offsetHours)}
                  cy={y}
                  r={retry ? 15.25 : 12}
                />
              );
            })}
          </g>
        );
      })}
      <circle className="fh-blog-fork-origin" cx={ORIGIN_X} cy={ORIGIN_Y} r={18} />
    </svg>
  );
}
