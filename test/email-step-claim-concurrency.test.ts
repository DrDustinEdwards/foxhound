import { describe, expect, it } from "vitest";

import { recoverySteps } from "~/db/schema";
import { buildEmailStepPatch } from "~/lib/engine/execute-step";
import { buildRetryStepPatch } from "~/lib/engine/retry-step";

import { createInMemoryDb, runStatement } from "./helpers/inmemory-db";
import { addAccount, addFailedPayment } from "./helpers/seed";

// The email step claim (WHERE executed_at IS NULL) admits one writer, so a cron tick racing the manual
// trigger cannot send a dunning email twice. Run against real SQLite so the actual WHERE clause is tested.

const now = new Date("2026-08-11T00:00:00.000Z");
const later = new Date("2026-08-11T00:05:00.000Z");

/** One account, one failed payment, one UNEXECUTED email step (step_e). */
function seedPendingEmailStep() {
  const { sqlite, db } = createInMemoryDb();
  addAccount(sqlite);
  addFailedPayment(sqlite);
  runStatement(
    sqlite,
    db.insert(recoverySteps).values({
      id: "step_e",
      accountId: "acct_1",
      failedPaymentId: "fp_1",
      stepType: "email_day1",
      scheduledAt: now,
      executedAt: null,
      result: null,
      attemptCount: 0,
    }),
  );
  return { sqlite, db };
}

function readStep(sqlite: ReturnType<typeof seedPendingEmailStep>["sqlite"]) {
  return sqlite
    .prepare("select result, executed_at, attempt_count from recovery_steps where id = 'step_e'")
    .get() as { result: string | null; executed_at: number | null; attempt_count: number };
}

const terminal = (result: string, executedAt: Date) => ({
  attemptCount: 1,
  lastAttemptError: null,
  nextRetryAt: null,
  executedAt,
  result,
});

describe("the email step claim admits exactly one writer", () => {
  it("a step still in BACKOFF is untouched by the claim: the retry transition still lands", () => {
    const { sqlite, db } = seedPendingEmailStep();

    // A transient send failure leaves executed_at NULL; the claim must not block that write.
    const changes = runStatement(
      sqlite,
      buildEmailStepPatch(db, "step_e", {
        attemptCount: 1,
        lastAttemptError: "smtp timeout",
        nextRetryAt: later,
        executedAt: null,
        result: null,
      }),
    );

    expect(changes).toBe(1);
    const row = readStep(sqlite);
    expect(row.attempt_count).toBe(1);
    expect(row.executed_at).toBeNull();

    const finish = runStatement(
      sqlite,
      buildEmailStepPatch(db, "step_e", terminal("email_sent", later)),
    );
    expect(finish).toBe(1);
    expect(readStep(sqlite).result).toBe("email_sent");
  });

  it("the retry patch claims the same way", () => {
    const { sqlite, db } = seedPendingEmailStep();

    const first = runStatement(
      sqlite,
      buildRetryStepPatch(db, "step_e", {
        executedAt: now,
        result: "retry_succeeded",
        retryResult: "retry_succeeded",
      }),
    );
    const second = runStatement(
      sqlite,
      buildRetryStepPatch(db, "step_e", {
        executedAt: later,
        result: "retry_failed",
        retryResult: "retry_failed",
      }),
    );

    expect(first).toBe(1);
    expect(second).toBe(0);
    expect(readStep(sqlite).result).toBe("retry_succeeded");
  });
});

describe("a step canceled while a run held it", () => {
  function seedCanceled() {
    const seeded = seedPendingEmailStep();
    runStatement(seeded.sqlite, seeded.db.update(recoverySteps).set({ result: "cancelled" }));
    return seeded;
  }

  it("stays canceled through a backoff or a failed send, neither of which did anything", () => {
    const { sqlite, db } = seedCanceled();
    const backoff = {
      attemptCount: 1,
      lastAttemptError: "smtp timeout",
      nextRetryAt: later,
      executedAt: null,
      result: null,
    };
    expect(runStatement(sqlite, buildEmailStepPatch(db, "step_e", backoff))).toBe(0);
    expect(
      runStatement(sqlite, buildEmailStepPatch(db, "step_e", terminal("email_failed", now))),
    ).toBe(0);
    expect(readStep(sqlite).result).toBe("cancelled");
  });

  it("records what did happen: the email that left, or the charge that was made", () => {
    const mailed = seedCanceled();
    runStatement(
      mailed.sqlite,
      buildEmailStepPatch(mailed.db, "step_e", terminal("email_sent", now)),
    );
    expect(readStep(mailed.sqlite).result).toBe("email_sent");

    const charged = seedCanceled();
    runStatement(
      charged.sqlite,
      buildRetryStepPatch(charged.db, "step_e", {
        executedAt: now,
        result: "retry_succeeded",
        retryResult: "retry_succeeded",
      }),
    );
    expect(readStep(charged.sqlite).result).toBe("retry_succeeded");
  });
});
