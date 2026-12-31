import { describe, expect, it } from "vitest";

import {
  RECOVERY_SCHEDULES,
  isEmailStep,
  isRetryStep,
  planRecoverySteps,
  unpaidSince,
} from "~/lib/recovery/schedule";
import type { DeclineCategory } from "~/lib/constants";

describe("recovery schedules (silent-first)", () => {
  it("schedules are strictly increasing in time", () => {
    for (const category of Object.keys(RECOVERY_SCHEDULES) as DeclineCategory[]) {
      const offsets = RECOVERY_SCHEDULES[category].map((s) => s.offsetHours);
      for (let i = 1; i < offsets.length; i += 1) {
        expect(offsets[i]).toBeGreaterThan(offsets[i - 1]);
      }
    }
  });
});

describe("revoked authorization: one-step hold", () => {
  const detectedAt = new Date("2026-07-01T00:00:00.000Z");

  it("plans exactly one email step and nothing else", () => {
    const plan = planRecoverySteps({
      failedPaymentId: "fp_rev",
      accountId: "acc_1",
      declineCategory: "revoked",
      detectedAt,
    });
    expect(plan.length).toBe(1);
    expect(plan[0].stepNumber).toBe(1);
    expect(isEmailStep(plan[0].stepType)).toBe(true);
    expect(plan.some((p) => isRetryStep(p.stepType))).toBe(false);
    // Sent soon (2h), a prompt cancel-or-update ask, not a delayed dunning cadence.
    expect(plan[0].scheduledAt.getTime()).toBe(detectedAt.getTime() + 2 * 3600_000);
  });
});

describe("a sequence ends before the subscription's next invoice", () => {
  const DAY = 86_400_000;
  const at = new Date("2026-07-01T00:00:00.000Z");
  /** The soft schedule's steps as [type, day], with the next invoice `daysLeft` away. */
  function days(daysLeft: number | null, periodDays = 30) {
    return planRecoverySteps({
      failedPaymentId: "fp_1",
      accountId: "acc_1",
      declineCategory: "soft",
      detectedAt: at,
      billingPeriod:
        daysLeft === null
          ? null
          : { endsAt: new Date(at.getTime() + daysLeft * DAY), lengthMs: periodDays * DAY },
    }).map((s) => [s.stepType, (s.scheduledAt.getTime() - at.getTime()) / DAY] as const);
  }

  it("monthly: the last email moves to the day before the next invoice", () => {
    expect(days(30).slice(-2)).toEqual([
      ["retry_day21", 21],
      ["email_day30", 29],
    ]);
  });

  it("with two weeks used up by Stripe's own retries, every step still fits", () => {
    const plan = days(20);
    expect(plan.slice(-3)).toEqual([
      ["email_day14", 14],
      ["retry_day21", 16.5],
      ["email_day30", 19],
    ]);
  });

  it("drops what has no room, and never plans less than the first three days", () => {
    expect(days(15).at(-1)).toEqual(["email_day14", 14]);
    expect(days(1).map(([type]) => type)).toEqual([
      "retry_early",
      "email_day1",
      "retry_day2",
      "email_day3",
    ]);
  });

  it("a period already over is counted on to the next one", () => {
    expect(days(-10)).toEqual(days(20));
  });

  it("annual, or no known period, keeps the full schedule", () => {
    expect(days(365, 365)).toEqual(days(null));
    expect(days(null).at(-1)).toEqual(["email_day30", 30]);
  });
});

describe("unpaidSince", () => {
  const failed = new Date("2026-07-01T00:00:00.000Z");
  const after = (days: number) => new Date(failed.getTime() + days * 86_400_000);

  it("names the date when an email goes well before or after the age its words state", () => {
    expect(unpaidSince("email_day14", failed, after(1))).toEqual(failed);
    expect(unpaidSince("email_day7", failed, after(20))).toEqual(failed);
    expect(unpaidSince("email_day7", failed, after(7))).toBeNull();
  });
});
