import { WIN_BACK_SCHEDULE } from "./schedule";
import { HOUR_MS } from "~/lib/constants";

// One sequence per subscription is enforced by win_back_sequences_account_subscription_uq.

export const WINBACK_STATUS = {
  ACTIVE: "active",
  REACTIVATED: "reactivated",
  EXHAUSTED: "exhausted",
  RESOLVED: "resolved",
} as const;
export type WinbackStatus = (typeof WINBACK_STATUS)[keyof typeof WINBACK_STATUS];

export interface WinbackTransitionInput {
  /** The subscription reactivated (the win we bill/celebrate). */
  reactivated: boolean;
  /** Hard-canceled or resolved outside the sequence. */
  resolvedElsewhere: boolean;
  /** This was the final scheduled step. */
  isLastStep: boolean;
}

/** Once the last step runs with no reactivation the sequence is `exhausted`, never left `active`. */
export function nextWinbackStatus(input: WinbackTransitionInput): WinbackStatus {
  if (input.reactivated) return WINBACK_STATUS.REACTIVATED;
  if (input.resolvedElsewhere) return WINBACK_STATUS.RESOLVED;
  if (input.isLastStep) return WINBACK_STATUS.EXHAUSTED;
  return WINBACK_STATUS.ACTIVE;
}

export interface PlannedWinbackStep {
  winBackSequenceId: string;
  accountId: string;
  stepNumber: number;
  scheduledAt: Date;
}

/** Scheduled off the cancellation time; step1OffsetHours overrides the first step. */
export function planWinbackSteps(input: {
  winBackSequenceId: string;
  accountId: string;
  canceledAt: Date;
  step1OffsetHours?: number;
}): PlannedWinbackStep[] {
  return WIN_BACK_SCHEDULE.map((step) => {
    const offsetHours =
      step.stepNumber === 1 && input.step1OffsetHours !== undefined
        ? input.step1OffsetHours
        : step.offsetHours;
    return {
      winBackSequenceId: input.winBackSequenceId,
      accountId: input.accountId,
      stepNumber: step.stepNumber,
      scheduledAt: new Date(input.canceledAt.getTime() + offsetHours * HOUR_MS),
    };
  });
}

export function isLastWinbackStep(stepNumber: number): boolean {
  return stepNumber >= WIN_BACK_SCHEDULE.length;
}

/** ONLY `reactivated` AND `resolved` refuse the email's button; `exhausted` deliberately does not. */
export function isWinbackResubscribable(status: string): boolean {
  return status !== WINBACK_STATUS.REACTIVATED && status !== WINBACK_STATUS.RESOLVED;
}
