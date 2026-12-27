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

// Recovery schedules: the ordered steps run after a failed payment, per decline category. Fraud
// never retries (a 21-day retry risks the issuer's fraud counter -> higher fees).

export interface ScheduledStep {
  stepType: string;
  offsetHours: number;
}

/** A charge on a card the customer just saved (cron/new-card.ts). In no schedule: it is made when the card is. */
export const RETRY_NEW_CARD = "retry_new_card";

/** Another payment's email that asked for this one too, when no email of this payment's own was near enough to replace
 *  (cron/due-together.ts). In no schedule. */
export const EMAIL_LISTED = "email_listed";

/** Step-type prefixes. A step is a silent retry iff it starts with `retry_`. */
export function isRetryStep(stepType: string): boolean {
  return stepType.startsWith("retry_");
}
export function isEmailStep(stepType: string): boolean {
  return stepType.startsWith("email_");
}

const step = (stepType: string, offsetHours: number): ScheduledStep => ({ stepType, offsetHours });

// The steps several schedules share, at the same offset.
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
  // Expired cards re-decline on retry; recovery needs a card update, so the first step is the email
  // that carries the update link.
  expired: [EMAIL_DAY1, EMAIL_DAY3, EMAIL_DAY7, EMAIL_DAY14, RETRY_DAY21, EMAIL_DAY30],
  // Fraud never retries (issuer fraud-counter risk). Email-only, gentle cadence.
  fraud: [
    step("email_day1", STEP_TIMING_FRAUD_EMAIL_DAY1_HOURS),
    EMAIL_DAY3,
    EMAIL_DAY7,
    EMAIL_DAY14,
    EMAIL_DAY30,
  ],
  // The customer explicitly revoked authorization. The single send IS the hold.
  revoked: [step("email_revoked", STEP_TIMING_REVOKED_EMAIL_HOURS)],
  // Unrecognized/unmapped decline codes fail closed: no silent retry against a
  // code the engine cannot classify. The expired emails' days (email carrying
  // the card-update link), without expired's guarded day 21 retry.
  unknown: [EMAIL_DAY1, EMAIL_DAY3, EMAIL_DAY7, EMAIL_DAY14, EMAIL_DAY30],
};

/** A failed one-time payment: three emails and no retry, whatever the decline. The first waits an hour, because a
 *  customer whose card is declined at a checkout usually tries another card on the spot, and that payment going
 *  through ends the recovery before anything is sent. */
export const ONE_TIME_SCHEDULE: ScheduledStep[] = [EMAIL_DAY1, EMAIL_DAY3, EMAIL_DAY7];
/** Hours from a one-time payment's intake to its first email: the first step's scheduled_at, less this, is when its
 *  sequence started. */
export const ONE_TIME_FIRST_STEP_HOURS = EMAIL_DAY1.offsetHours;

export const WIN_BACK_SCHEDULE: { stepNumber: number; offsetHours: number }[] = [
  { stepNumber: 1, offsetHours: WINBACK_STEP1_HOURS },
  { stepNumber: 2, offsetHours: WINBACK_STEP2_HOURS },
  { stepNumber: 3, offsetHours: WINBACK_STEP3_HOURS },
];

/** The billing period behind a failed subscription invoice. */
export interface BillingPeriod {
  /** When a period ends and the next invoice is due. It may already have passed; the next one follows from the length. */
  endsAt: Date;
  lengthMs: number;
}

/** The first period end after `from`. */
function nextPeriodEndMs(period: BillingPeriod, from: Date): number {
  const behind = from.getTime() - period.endsAt.getTime();
  if (behind < 0) return period.endsAt.getTime();
  return period.endsAt.getTime() + (Math.floor(behind / period.lengthMs) + 1) * period.lengthMs;
}

/**
 * Fit a schedule inside the time left before the next invoice, so a customer is not chased for two at once. Steps
 * that fit keep their time. The last of those that do not are moved into what is left, evenly and at least
 * MIN_FITTED_STEP_GAP_HOURS apart; the rest are dropped. However close the next invoice is, the steps through day 3 stay. A period longer than the schedule changes nothing.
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
  /** The schedule anchor, step scheduledAt = detectedAt + offset: when Foxhound took the failure in, or when Stripe
   *  gave up on it. Not when it failed (failed_payments.detected_at), which can be days earlier. */
  detectedAt: Date;
  /** When the payment failed, for one that may have been taken in late (the history read when an account is linked):
   *  a late start gets a shorter plan. */
  failedAt?: Date;
  /** failed_payments.kind, an invoice Stripe charges itself when absent. A one-time payment gets its own schedule,
   *  and any kind Foxhound may not charge a stored card for gets the category's schedule without its retries. */
  kind?: string;
  /** The failed invoice's billing period, when it has one. */
  billingPeriod?: BillingPeriod | null;
}

/** A recovery_steps insert row (subset of columns the planner sets). */
export interface PlannedRecoveryStep {
  failedPaymentId: string;
  accountId: string;
  stepType: string;
  stepNumber: number;
  scheduledAt: Date;
}

/** How long after the failure each email that says so in words goes out, in days. */
const STATED_AGE_DAYS: Record<string, number> = { email_day1: 1, email_day7: 7, email_day14: 14 };
/** How far past that age an email can go and its words still be true. */
const STATED_AGE_SLACK_DAYS = 3;

/** The failure's date for an email whose own words ("your recent payment", "it has been a week") no longer fit the
 *  payment's age, or null when they do. The email names the date instead. */
export function unpaidSince(stepType: string, failedAt: Date, now: Date): Date | null {
  const stated = STATED_AGE_DAYS[stepType];
  if (stated === undefined) return null;
  const ageDays = (now.getTime() - failedAt.getTime()) / DAY_MS;
  return ageDays > stated + STATED_AGE_SLACK_DAYS ? failedAt : null;
}

/** Plan the full recovery_steps sequence for a failed payment. */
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
