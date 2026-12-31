import {
  DAY_MS,
  type DeclineCategory,
  HOUR_MS,
  LATE_START_DAYS,
  MIN_FITTED_STEP_GAP_HOURS,
  PERIOD_END_MARGIN_HOURS,
  RECOVERY_MAX_AGE_DAYS,
  STEP_TIMING_EMAIL_DAY14_HOURS,
  STEP_TIMING_EMAIL_DAY1_HOURS,
  STEP_TIMING_EMAIL_DAY30_HOURS,
  STEP_TIMING_EMAIL_DAY3_HOURS,
  STEP_TIMING_EMAIL_DAY7_HOURS,
  STEP_TIMING_FRAUD_EMAIL_DAY1_HOURS,
  STEP_TIMING_NETWORK_EMAIL_DAY3_HOURS,
  STEP_TIMING_NETWORK_RETRY_DAY2_HOURS,
  STEP_TIMING_RETRY_4HR_HOURS,
  STEP_TIMING_RETRY_DAY21_HOURS,
  STEP_TIMING_RETRY_DAY2_HOURS,
  STEP_TIMING_RETRY_EARLY_HOURS,
  STEP_TIMING_REVOKED_EMAIL_HOURS,
  STEP_TIMING_SOFT_EMAIL_DAY1_HOURS,
  WINBACK_STEP1_HOURS,
  WINBACK_STEP2_HOURS,
  WINBACK_STEP3_HOURS,
} from "~/lib/constants";
import { chargedByFoxhound, isOneTimePayment, KIND_INVOICE } from "./payment-kind";

// Fraud never retries: a retry risks the issuer's fraud counter and higher fees.

export interface ScheduledStep {
  stepType: string;
  offsetHours: number;
}

/** A charge on a just-saved card (cron/new-card.ts). In no schedule. */
export const RETRY_NEW_CARD = "retry_new_card";

/** Another payment's email that asked for this one too (cron/due-together.ts). In no schedule. */
export const EMAIL_LISTED = "email_listed";

export function isRetryStep(stepType: string): boolean {
  return stepType.startsWith("retry_");
}
export function isEmailStep(stepType: string): boolean {
  return stepType.startsWith("email_");
}

const step = (stepType: string, offsetHours: number): ScheduledStep => ({ stepType, offsetHours });

const EMAIL_DAY1 = step("email_day1", STEP_TIMING_EMAIL_DAY1_HOURS);
const EMAIL_DAY3 = step("email_day3", STEP_TIMING_EMAIL_DAY3_HOURS);
const EMAIL_DAY7 = step("email_day7", STEP_TIMING_EMAIL_DAY7_HOURS);
const EMAIL_DAY14 = step("email_day14", STEP_TIMING_EMAIL_DAY14_HOURS);
const RETRY_DAY21 = step("retry_day21", STEP_TIMING_RETRY_DAY21_HOURS);
const EMAIL_DAY30 = step("email_day30", STEP_TIMING_EMAIL_DAY30_HOURS);

export const RECOVERY_SCHEDULES: Record<DeclineCategory, ScheduledStep[]> = {
  soft: [
    step("retry_early", STEP_TIMING_RETRY_EARLY_HOURS),
    step("email_day1", STEP_TIMING_SOFT_EMAIL_DAY1_HOURS),
    step("retry_day2", STEP_TIMING_RETRY_DAY2_HOURS),
    EMAIL_DAY3,
    EMAIL_DAY7,
    EMAIL_DAY14,
    RETRY_DAY21,
    EMAIL_DAY30,
  ],
  network: [
    step("retry_4hr", STEP_TIMING_RETRY_4HR_HOURS),
    step("retry_day2", STEP_TIMING_NETWORK_RETRY_DAY2_HOURS),
    step("email_day3", STEP_TIMING_NETWORK_EMAIL_DAY3_HOURS),
    EMAIL_DAY7,
    EMAIL_DAY14,
    RETRY_DAY21,
    EMAIL_DAY30,
  ],
  // Expired cards re-decline on retry, so the first step is the email with the update link.
  expired: [EMAIL_DAY1, EMAIL_DAY3, EMAIL_DAY7, EMAIL_DAY14, RETRY_DAY21, EMAIL_DAY30],
  fraud: [
    step("email_day1", STEP_TIMING_FRAUD_EMAIL_DAY1_HOURS),
    EMAIL_DAY3,
    EMAIL_DAY7,
    EMAIL_DAY14,
    EMAIL_DAY30,
  ],
  // The single send IS the hold.
  revoked: [step("email_revoked", STEP_TIMING_REVOKED_EMAIL_HOURS)],
  // Fails closed: no retry on a code the engine cannot classify, so not even expired's guarded day 21.
  unknown: [EMAIL_DAY1, EMAIL_DAY3, EMAIL_DAY7, EMAIL_DAY14, EMAIL_DAY30],
};

/** Three emails, no retry. The first waits an hour: a customer declined at checkout usually tries another card,
 *  which ends the recovery before anything is sent. */
export const ONE_TIME_SCHEDULE: ScheduledStep[] = [EMAIL_DAY1, EMAIL_DAY3, EMAIL_DAY7];
/** The first step's scheduled_at, less this, is when the sequence started. */
export const ONE_TIME_FIRST_STEP_HOURS = EMAIL_DAY1.offsetHours;

export const WIN_BACK_SCHEDULE: { stepNumber: number; offsetHours: number }[] = [
  { stepNumber: 1, offsetHours: WINBACK_STEP1_HOURS },
  { stepNumber: 2, offsetHours: WINBACK_STEP2_HOURS },
  { stepNumber: 3, offsetHours: WINBACK_STEP3_HOURS },
];

export interface BillingPeriod {
  /** May already have passed; the next follows from the length. */
  endsAt: Date;
  lengthMs: number;
}

function nextPeriodEndMs(period: BillingPeriod, from: Date): number {
  const behind = from.getTime() - period.endsAt.getTime();
  if (behind < 0) return period.endsAt.getTime();
  return period.endsAt.getTime() + (Math.floor(behind / period.lengthMs) + 1) * period.lengthMs;
}

/**
 * Fit a schedule before the next invoice, so a customer is not chased for two at once. The last steps that do not
 * fit are spread over what is left, at least MIN_FITTED_STEP_GAP_HOURS apart; the rest drop. Steps through day 3
 * always stay.
 */
function fitToPeriod(schedule: ScheduledStep[], hoursLeft: number): ScheduledStep[] {
  const end = Math.max(hoursLeft - PERIOD_END_MARGIN_HOURS, STEP_TIMING_EMAIL_DAY3_HOURS);
  const kept = schedule.filter((s) => s.offsetHours <= end);
  const late = schedule.slice(kept.length);
  const last = kept.at(-1)?.offsetHours ?? 0;
  const room = Math.min(late.length, Math.floor((end - last) / MIN_FITTED_STEP_GAP_HOURS));
  const moved = late
    .slice(late.length - room)
    .map((s, i) => step(s.stepType, last + ((end - last) * (i + 1)) / room));
  return [...kept, ...moved];
}

export interface PlanRecoveryInput {
  failedPaymentId: string;
  accountId: string;
  declineCategory: DeclineCategory;
  /** The anchor: when Foxhound took the failure in or Stripe gave up, not failed_payments.detected_at, which can be
   *  days earlier. */
  detectedAt: Date;
  /** For a failure taken in late (the history read at account linking): a late start gets a shorter plan. */
  failedAt?: Date;
  /** An invoice when absent. A kind Foxhound may not charge gets no retries. */
  kind?: string;
  billingPeriod?: BillingPeriod | null;
}

/** The columns the planner sets. */
export interface PlannedRecoveryStep {
  failedPaymentId: string;
  accountId: string;
  stepType: string;
  stepNumber: number;
  scheduledAt: Date;
}

/** Days after failure at which an email's words say it goes out. */
const STATED_AGE_DAYS: Record<string, number> = { email_day1: 1, email_day7: 7, email_day14: 14 };
/** How far from that age an email can go and its words still be true. */
const STATED_AGE_SLACK_DAYS = 3;

/** The date to name when an email's own words ("it has been a week") no longer fit the payment's age, else null. */
export function unpaidSince(stepType: string, failedAt: Date, now: Date): Date | null {
  const stated = STATED_AGE_DAYS[stepType];
  if (stated === undefined) return null;
  const ageDays = (now.getTime() - failedAt.getTime()) / DAY_MS;
  return Math.abs(ageDays - stated) > STATED_AGE_SLACK_DAYS ? failedAt : null;
}

export function planRecoverySteps(input: PlanRecoveryInput): PlannedRecoveryStep[] {
  const kind = input.kind ?? KIND_INVOICE;
  const schedule = isOneTimePayment(kind)
    ? ONE_TIME_SCHEDULE
    : RECOVERY_SCHEDULES[input.declineCategory].filter(
        (step) => chargedByFoxhound(kind) || !isRetryStep(step.stepType),
      );
  const anchor = input.detectedAt;
  const fitted = input.billingPeriod
    ? fitToPeriod(
        schedule,
        (nextPeriodEndMs(input.billingPeriod, anchor) - anchor.getTime()) / HOUR_MS,
      )
    : schedule;
  const ageHours = (anchor.getTime() - (input.failedAt ?? anchor).getTime()) / HOUR_MS;
  const kept =
    ageHours > LATE_START_DAYS * 24
      ? fitted.filter(
          (s) =>
            s.offsetHours <= STEP_TIMING_EMAIL_DAY3_HOURS ||
            ageHours + s.offsetHours <= RECOVERY_MAX_AGE_DAYS * 24,
        )
      : fitted;
  return kept.map((step, i) => ({
    failedPaymentId: input.failedPaymentId,
    accountId: input.accountId,
    stepType: step.stepType,
    stepNumber: i + 1,
    scheduledAt: new Date(anchor.getTime() + step.offsetHours * HOUR_MS),
  }));
}
