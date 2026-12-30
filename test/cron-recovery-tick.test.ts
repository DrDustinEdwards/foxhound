import { oauthConnection } from "./helpers/connection";
import { describe, expect, it, vi } from "vitest";

import { SUBREQUEST_BUDGET } from "~/lib/admin/brake.server";
import { RECOVERY_TICK_LIMIT } from "~/lib/constants";
import { FAILED_STEP_IDS_IN_MESSAGE, runRecoveryTick } from "~/lib/cron/recovery-tick";
import { chooseStepsPerPayment, type DueStepRow } from "~/lib/cron/due-steps";

function row(overrides: Partial<DueStepRow> = {}): DueStepRow {
  return {
    stepId: "s1",
    stepType: "email_day1",
    stepNumber: 1,
    accountId: "acc_1",
    failedPaymentId: "fp_1",
    scheduledAt: new Date("2026-07-01T00:00:00.000Z"),
    nextRetryAt: null,
    attemptCount: 0,
    customBody: null,
    aiSubject: "S",
    aiBodyHtml: "<p>B</p>",
    invoiceId: "in_1",
    amountCents: 4200,
    currency: "usd",
    customerEmail: "c@example.com",
    customerName: null,
    declineCategory: "soft",
    kind: "invoice",
    liveSendsEnabled: true,
    oneTimeEmailsEnabled: true,
    detectedAt: new Date("2026-06-30T00:00:00.000Z"),
    connection: oauthConnection("iv:cipher"),
    merchantName: "Acme",
    brandVoice: null,
    merchantIndustry: null,
    primaryCustomerType: null,
    merchantMrrCents: null,
    merchantCurrency: null,
    brandVoiceSoft: null,
    brandVoiceExpired: null,
    brandVoiceNetwork: null,
    brandVoiceFraud: null,
    ...overrides,
  };
}

/** Permissive guard for tests about dispatch rather than gating (the real default stays fail-closed). */
const allowAll = async () => ({ tickEnabled: true, accountEligible: true });

describe("recovery tick: one step per payment, earliest due", () => {
  it("uses next_retry_at as the effective due time when a send was rescheduled", () => {
    const rows = [
      row({
        stepId: "resched",
        failedPaymentId: "fp_C",
        scheduledAt: new Date("2026-07-01T00:00:00.000Z"),
        nextRetryAt: new Date("2026-07-05T00:00:00.000Z"),
      }),
      row({
        stepId: "fresh",
        failedPaymentId: "fp_C",
        scheduledAt: new Date("2026-07-03T00:00:00.000Z"),
        nextRetryAt: null,
        stepNumber: 2,
      }),
    ];
    // fresh's effective time (Jul 3) beats resched's next_retry_at (Jul 5).
    expect(chooseStepsPerPayment(rows).map((c) => c.stepId)).toEqual(["fresh"]);
  });

  it("breaks a tie on the due time by the lower step number, whatever order the rows arrive in", () => {
    const at = new Date("2026-07-01T00:00:00.000Z");
    const rows = [
      row({ stepId: "later_step", failedPaymentId: "fp_T", scheduledAt: at, stepNumber: 3 }),
      row({ stepId: "earlier_step", failedPaymentId: "fp_T", scheduledAt: at, stepNumber: 2 }),
    ];
    expect(chooseStepsPerPayment(rows).map((c) => c.stepId)).toEqual(["earlier_step"]);
    expect(chooseStepsPerPayment([...rows].reverse()).map((c) => c.stepId)).toEqual([
      "earlier_step",
    ]);
  });
});

describe("recovery tick: dispatch, isolation, telemetry", () => {
  it("dispatches by step type, counts recoveries, and isolates a failing step", async () => {
    const due = [
      row({ stepId: "retry_ok", failedPaymentId: "fp_1", stepType: "retry_early" }),
      row({ stepId: "email_boom", failedPaymentId: "fp_2", stepType: "email_day1" }),
      row({ stepId: "email_ok", failedPaymentId: "fp_3", stepType: "email_day3" }),
    ];
    const retried: string[] = [];
    const emailed: string[] = [];
    const result = await runRecoveryTick({} as Env, {
      holdEmail: async () => false,
      query: async () => due,
      checkGuards: allowAll,
      runRetry: async (_env, ctx) => {
        retried.push(ctx.stepId);
        return { recovered: true };
      },
      runEmail: async (_env, ctx) => {
        emailed.push(ctx.stepId);
        if (ctx.stepId === "email_boom") throw new Error("EMAIL binding down");
        return {};
      },
    });
    expect(retried).toEqual(["retry_ok"]);
    expect(emailed).toContain("email_ok");
    expect(result.rowsProcessed).toBe(2); // 1 retry + 1 successful email
    expect(result.message).toMatch(/1 retries \(1 recovered\)/);
    expect(result.message).toMatch(/1 failed/);
  });

  it("charges a retry as its row stands when its turn comes, and not at all once it is no longer due", async () => {
    const charged: (string | null)[] = [];
    const result = await runRecoveryTick({} as Env, {
      query: async () => [
        row({ stepId: "still_due", failedPaymentId: "fp_1", stepType: "retry_early" }),
        row({ stepId: "since_paid", failedPaymentId: "fp_2", stepType: "retry_early" }),
      ],
      current: async (_env, due) =>
        due.stepId === "since_paid" ? null : { ...due, paymentMethodId: "pm_new" },
      checkGuards: allowAll,
      runRetry: async (_env, ctx) => {
        charged.push(ctx.paymentMethodId ?? null);
        return { recovered: false };
      },
    });
    expect(charged).toEqual(["pm_new"]);
    expect(result.message).toMatch(/1 retries .* 1 skipped/);
  });

  it("skips a retry step with no connected token instead of charging blind, and records the attempt", async () => {
    const due = [
      row({
        stepId: "no_token",
        stepType: "retry_early",
        connection: oauthConnection(null),
        attemptCount: 1,
      }),
    ];
    let charged = false;
    const recorded: { stepId: string; attemptCount: number }[] = [];
    const result = await runRecoveryTick({} as Env, {
      holdEmail: async () => false,
      query: async () => due,
      checkGuards: allowAll,
      runRetry: async () => {
        charged = true;
        return { recovered: false };
      },
      runEmail: async () => ({}),
      flipExhausted: async () => [],
      recordMissingToken: async (_env, step) => {
        recorded.push(step);
        return null;
      },
    });
    expect(charged).toBe(false);
    expect(result.rowsProcessed).toBe(0);
    expect(result.message).toMatch(/1 skipped/);
    expect(recorded).toEqual([{ stepId: "no_token", attemptCount: 1 }]);
  });
});

describe("a retry held because the connection's charges are off", () => {
  it("is put back instead of staying due, and is not charged", async () => {
    const held: string[] = [];
    let charged = false;
    const result = await runRecoveryTick({} as Env, {
      query: async () => [row({ stepId: "off", stepType: "retry_early", chargesEnabled: false })],
      checkGuards: allowAll,
      runRetry: async () => {
        charged = true;
        return { recovered: false };
      },
      flipExhausted: async () => [],
      holdChargesOff: async (_env, stepId) => {
        held.push(stepId);
      },
    });
    expect(charged).toBe(false);
    expect(held).toEqual(["off"]);
    expect(result.rowsProcessed).toBe(0);
  });
});

describe("the brake stops work already in flight, not just the next run", () => {
  const threeSteps = [
    row({ stepId: "s1", failedPaymentId: "fp_1", stepType: "retry_early" }),
    row({ stepId: "s2", failedPaymentId: "fp_2", stepType: "retry_early" }),
    row({ stepId: "s3", failedPaymentId: "fp_3", stepType: "retry_early" }),
  ];

  it("stops charging within ONE step when the account is paused mid-run", async () => {
    const charged: string[] = [];
    let checks = 0;
    const result = await runRecoveryTick({} as Env, {
      holdEmail: async () => false,
      query: async () => threeSteps,
      flipExhausted: async () => [],
      runRetry: async (_env, ctx) => {
        charged.push(ctx.stepId);
        return { recovered: false };
      },
      runEmail: async () => ({}),
      // The operator engages the brake after the first step has run.
      checkGuards: async () => {
        checks += 1;
        return { tickEnabled: true, accountEligible: checks <= 1 };
      },
    });

    expect(charged).toEqual(["s1"]);
    expect(checks).toBe(3); // re-checked per step, not once per run
    // Audited as skipped, never failed: nothing went wrong, an operator stopped it.
    expect(result.message).toMatch(/2 skipped \(account paused mid-run\)/);
    expect(result.message).toMatch(/0 failed/);
  });

  it("exits cleanly when the tick is disabled mid-run, leaving the rest re-selectable and skipping the sweep", async () => {
    const charged: string[] = [];
    let swept = 0;
    let checks = 0;
    const result = await runRecoveryTick({} as Env, {
      holdEmail: async () => false,
      query: async () => threeSteps,
      flipExhausted: async () => {
        swept += 1;
        return [];
      },
      runRetry: async (_env, ctx) => {
        charged.push(ctx.stepId);
        return { recovered: false };
      },
      runEmail: async () => ({}),
      checkGuards: async () => {
        checks += 1;
        return { tickEnabled: checks <= 2, accountEligible: true };
      },
    });

    expect(charged).toEqual(["s1", "s2"]);
    expect(swept).toBe(0);
    expect(result.message).toMatch(/exhausted-sweep skipped \(halted\)/);
    expect(result.message).toMatch(/HALTED \(tick disabled mid-run\)/);
    expect(result.message).toMatch(/0 failed/);
    expect(result.message).not.toMatch(/skipped \(account paused mid-run\)/);
  });
});

describe("RECOVERY_TICK_LIMIT is inside an honest subrequest budget", () => {
  // Five subrequests a step (guard read, Stripe or AI call, send, state write) plus four fixed per-run costs.
  it("a full batch fits the budget", () => {
    expect(RECOVERY_TICK_LIMIT * 5 + 4).toBeLessThan(SUBREQUEST_BUDGET);
  });
});

describe("a failing step is named, not just counted", () => {
  it("a non-Error throw is still named, and does not itself throw", async () => {
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
    let result;
    try {
      result = await runRecoveryTick({} as Env, {
        holdEmail: async () => false,
        query: async () => [row({ stepId: "s_string_throw" })],
        checkGuards: allowAll,
        runRetry: async () => ({ recovered: false }),
        runEmail: async () => {
          throw "just a string for buyer@example.test";
        },
        flipExhausted: async () => [],
        recordMissingToken: async () => null,
      });
    } finally {
      spy.mockRestore();
    }

    const line = logged.find((l) => l.includes("s_string_throw"));
    expect(line).toContain("just a string for [email]");
    expect(line).not.toContain("buyer@example.test");

    expect(result.message).toContain("s_string_throw(string)");
    expect(result.message).toMatch(/1 failed/);
  });

  it("past the limit the message says how many more failed", async () => {
    const many = Array.from({ length: FAILED_STEP_IDS_IN_MESSAGE + 3 }, (_, i) =>
      row({ stepId: `s_${i}`, failedPaymentId: `fp_${i}` }),
    );
    const result = await runRecoveryTick({} as Env, {
      holdEmail: async () => false,
      query: async () => many,
      checkGuards: allowAll,
      runRetry: async () => ({ recovered: false }),
      runEmail: async () => {
        throw new Error("outage");
      },
      flipExhausted: async () => [],
      recordMissingToken: async () => null,
    });

    expect(result.message).toContain("s_0");
    expect(result.message).toContain(`s_${FAILED_STEP_IDS_IN_MESSAGE - 1}`);
    expect(result.message).not.toContain(`s_${FAILED_STEP_IDS_IN_MESSAGE}(`);
    expect(result.message).toContain("+3 more");
    expect(result.message).toMatch(new RegExp(`${FAILED_STEP_IDS_IN_MESSAGE + 3} failed`));
  });
});
