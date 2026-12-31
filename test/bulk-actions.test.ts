import type Database from "better-sqlite3";
import { oauthConnection } from "./helpers/connection";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import type { Db } from "~/db";
import { failedPayments, recoverySteps } from "~/db/schema";
import { BULK_ACTION_CONCURRENCY, BULK_ACTION_MAX_PER_SUBMISSION } from "~/lib/constants";
import { queryRunnableStep, type DueStepRow } from "~/lib/cron/due-steps";
import { mapWithConcurrency, runBulkAction } from "~/lib/recovery/bulk-actions.server";
import {
  actionableSelection,
  BULK_ACTION_INTENTS,
  failedIds,
  isBulkRefusal,
  orderForDisplay,
  toItemResult,
} from "~/lib/recovery/bulk-results";
import {
  manualActionIdempotencyKey,
  type ManualActionCommit,
} from "~/lib/recovery/manual-actions.server";
import { type ResendDeps, type TriggerDeps } from "~/lib/recovery/manual-action-deps.server";

import { createInMemoryDb, runStatement } from "./helpers/inmemory-db";
import { addAccount, addFailedPayment } from "./helpers/seed";

// The bulk layer is fan-out and aggregation only; per-payment semantics belong to dispatchManualAction. The end-to-end
// cases run the real dispatcher on in-memory SQLite, and trigger's loadStep is the real query.

const now = new Date("2026-08-13T00:00:00.000Z");

interface PaymentSeed {
  id: string;
  accountId?: string;
  status?: string;
  steps?: { id: string; stepType?: string }[];
}

/** acc_1 is the caller's account, acc_2 is somebody else's, so a cross-account
 *  id is a genuine probe rather than a made up string. */
function seed(payments: PaymentSeed[], opts: { paused?: boolean } = {}) {
  const { sqlite, db } = createInMemoryDb();
  addAccount(sqlite, { id: "acc_1", processingPaused: !!opts.paused, liveSendsEnabled: true });
  addAccount(sqlite, { id: "acc_2", liveSendsEnabled: true });
  for (const p of payments) {
    const accountId = p.accountId ?? "acc_1";
    addFailedPayment(sqlite, {
      id: p.id,
      accountId,
      stripeCustomerId: `cus_${p.id}`,
      status: p.status ?? "active",
      detectedAt: now,
    });
    for (const step of p.steps ?? []) {
      runStatement(
        sqlite,
        db.insert(recoverySteps).values({
          id: step.id,
          accountId,
          failedPaymentId: p.id,
          stepType: step.stepType ?? "email_day1",
          scheduledAt: now,
          attemptCount: 0,
        }),
      );
    }
  }
  return { sqlite, db };
}

const ACTIVE_WITH_EMAIL: PaymentSeed = { id: "fp_step", steps: [{ id: "st_step" }] };
const ACTIVE_NO_STEP: PaymentSeed = { id: "fp_nostep" };
const RECOVERED: PaymentSeed = { id: "fp_recovered", status: "recovered" };
const THEIRS: PaymentSeed = { id: "fp_theirs", accountId: "acc_2" };

/** An in-transaction commit: the batch's real compiled statements against the real schema, recording every key it was
 *  handed. A constraint violation throws exactly as the real committer's would, so the outcomes-key race is real. */
function inMemoryCommit(
  sqlite: Database.Database,
  db: Db,
  keys: string[] = [],
): ManualActionCommit {
  return async (_accountId, idempotencyKey, build) => {
    keys.push(idempotencyKey);
    const batch = build(db);
    sqlite.transaction(() => {
      for (const statement of batch) runStatement(sqlite, statement);
    })();
    return { applied: true };
  };
}

/** Seams that fail loudly, so a bulk action reaching a mailer or an executor it did not intend to gets an error. */
function loudTriggerDeps(): TriggerDeps {
  return {
    loadStep: async () => {
      throw new Error("loadStep called unexpectedly");
    },
    runRetry: async () => {
      throw new Error("runRetry called unexpectedly");
    },
    runEmail: async () => {
      throw new Error("runEmail called unexpectedly");
    },
  };
}

function loudResendDeps(): ResendDeps {
  return {
    send: async () => {
      throw new Error("resend.send called unexpectedly");
    },
  };
}

/** Trigger deps whose loadStep is the real account-scoped query, so the brake is exercised by the condition the cron
 *  uses. The executors are stubs that write what a real executor would write. */
function realLoadStepDeps(
  sqlite: Database.Database,
  db: Db,
  over: Partial<TriggerDeps> = {},
): TriggerDeps {
  return {
    loadStep: (accountId, stepId) => queryRunnableStep(db, accountId, stepId),
    runRetry: async () => {
      throw new Error("runRetry called unexpectedly");
    },
    runEmail: async (ctx) => {
      runStatement(
        sqlite,
        db
          .update(recoverySteps)
          .set({ executedAt: now, result: "email_sent", aiSubject: "Your payment failed" })
          .where(eq(recoverySteps.id, (ctx as unknown as DueStepRow).stepId)),
      );
      return {
        action: "email",
        sent: true,
        result: "email_sent",
        usedTemplate: false,
        templateReason: null,
        coveredStepIds: [],
      };
    },
    ...over,
  };
}

function statusOf(sqlite: Database.Database, id: string): string {
  return (
    sqlite.prepare("select status from failed_payments where id = ?").get(id) as {
      status: string;
    }
  ).status;
}

function outcomeRows(sqlite: Database.Database) {
  return sqlite
    .prepare(
      "select idempotency_key, attribution_kind, outcome from outcomes order by idempotency_key",
    )
    .all() as { idempotency_key: string; attribution_kind: string; outcome: string }[];
}

function run(
  sqlite: Database.Database,
  db: Db,
  intent: string,
  ids: string[],
  opts: { keys?: string[]; trigger?: TriggerDeps; accountId?: string } = {},
) {
  return runBulkAction({
    db,
    accountId: opts.accountId ?? "acc_1",
    intent,
    ids,
    commit: inMemoryCommit(sqlite, db, opts.keys ?? []),
    trigger: opts.trigger ?? loudTriggerDeps(),
    resend: loudResendDeps(),
    now,
  });
}

/** Narrow past the refusal union; fails the test if it was a refusal. */
function results(outcome: Awaited<ReturnType<typeof runBulkAction>>) {
  expect(isBulkRefusal(outcome)).toBe(false);
  if (isBulkRefusal(outcome)) throw new Error("refused");
  return outcome.results;
}

describe("bulk actions: a mixed selection is answered payment by payment", () => {
  const MIXED = [ACTIVE_WITH_EMAIL, ACTIVE_NO_STEP, RECOVERED, THEIRS];

  it("adds NO key scheme: each payment keeps the key the single path assigns", async () => {
    const { sqlite, db } = seed(MIXED);
    const keys: string[] = [];
    await run(sqlite, db, "cancel", ["fp_step", "fp_nostep"], { keys });

    expect(keys).toEqual([
      manualActionIdempotencyKey("cancel", "fp_step"),
      manualActionIdempotencyKey("cancel", "fp_nostep"),
    ]);
  });

  it("a payment whose action throws is its own failed row, and the rest are still answered", async () => {
    const { sqlite, db } = seed(MIXED);
    const out = await run(sqlite, db, "trigger", ["fp_step", "fp_recovered"]);
    expect(results(out)).toEqual([
      { id: "fp_step", ok: false, reason: "unexpected", detail: null },
      expect.objectContaining({ id: "fp_recovered", reason: "not_active" }),
    ]);
  });

  it("submitting the same id twice does it once, not twice", async () => {
    const { sqlite, db } = seed(MIXED);
    const keys: string[] = [];
    const out = await run(sqlite, db, "cancel", ["fp_step", "fp_step"], { keys });

    expect(results(out)).toHaveLength(1);
    expect(keys).toHaveLength(1);
  });
});

describe("bulk trigger: every executor status keeps its own name", () => {
  it("runs nothing when the step the row showed has already run", async () => {
    const { sqlite, db } = seed([ACTIVE_WITH_EMAIL]);
    const out = results(
      await runBulkAction({
        db,
        accountId: "acc_1",
        intent: "trigger",
        ids: ["fp_step"],
        stepOf: () => "st_already_run",
        commit: inMemoryCommit(sqlite, db, []),
        trigger: loudTriggerDeps(),
        resend: loudResendDeps(),
        now,
      }),
    );
    expect(out).toEqual([{ id: "fp_step", ok: false, reason: "step_changed", detail: null }]);
  });

  it("runs what can run and names each refusal distinctly, with no folding", async () => {
    const { sqlite, db } = seed([ACTIVE_WITH_EMAIL, ACTIVE_NO_STEP, RECOVERED, THEIRS]);
    const out = await run(
      sqlite,
      db,
      "trigger",
      ["fp_step", "fp_nostep", "fp_recovered", "fp_theirs", "fp_missing"],
      { trigger: realLoadStepDeps(sqlite, db) },
    );

    expect(results(out)).toEqual([
      // The step ran, and the report carries what was STORED, not a bare ok.
      { id: "fp_step", ok: true, reason: null, detail: "email_sent" },
      { id: "fp_nostep", ok: false, reason: "no_pending_step", detail: null },
      { id: "fp_recovered", ok: false, reason: "not_active", detail: null },
      { id: "fp_theirs", ok: false, reason: "not_found", detail: null },
      { id: "fp_missing", ok: false, reason: "not_found", detail: null },
    ]);
  });

  it.each([
    // The stored result stays null: the send-attempt state machine left it retryable and the tick still owns it.
    ["a step left unexecuted is send_retrying, distinct from a failure", null, "send_retrying"],
    [
      "a suppressed recipient is customer_unsubscribed, not a reported send",
      "email_skipped_suppressed",
      "customer_unsubscribed",
    ],
  ])("%s", async (_name, result, reason) => {
    const { sqlite, db } = seed([ACTIVE_WITH_EMAIL]);
    const out = await run(sqlite, db, "trigger", ["fp_step"], {
      trigger: realLoadStepDeps(sqlite, db, {
        runEmail: async () => {
          if (result) await db.update(recoverySteps).set({ executedAt: now, result });
          return {
            action: "email",
            sent: false,
            result,
            usedTemplate: false,
            templateReason: null,
            coveredStepIds: [],
          };
        },
      }),
    });
    expect(results(out)).toEqual([{ id: "fp_step", ok: false, reason, detail: null }]);
  });

  it("a retry with no connected account is step_failed CARRYING its reason", async () => {
    const { sqlite, db } = seed([
      { id: "fp_step", steps: [{ id: "st_step", stepType: "retry_4hr" }] },
    ]);
    const out = await run(sqlite, db, "trigger", ["fp_step"], {
      trigger: {
        ...realLoadStepDeps(sqlite, db),
        loadStep: async () =>
          ({
            stepId: "st_step",
            stepType: "retry_4hr",
            stepNumber: 1,
            accountId: "acc_1",
            failedPaymentId: "fp_step",
            scheduledAt: now,
            nextRetryAt: null,
            attemptCount: 0,
            customBody: null,
            aiSubject: null,
            aiBodyHtml: null,
            invoiceId: "in_fp_step",
            amountCents: 4200,
            currency: "usd",
            customerEmail: "customer@example.com",
            declineCategory: "soft",
            liveSendsEnabled: true,
            connection: oauthConnection(null),
            merchantName: "Acme",
            brandVoice: null,
          }) as unknown as DueStepRow,
      },
    });
    expect(results(out)).toEqual([
      { id: "fp_step", ok: false, reason: "step_failed", detail: "retry_no_connection" },
    ]);
  });

  it("THE BRAKE IS ACCOUNT-WIDE, so it is never one row of a mixed selection", async () => {
    // The real loadStep's account-eligibility condition excludes a paused account, so for one account the brake is all
    // or nothing.
    const { sqlite, db } = seed([ACTIVE_WITH_EMAIL, { id: "fp_two", steps: [{ id: "st_two" }] }], {
      paused: true,
    });
    const out = await run(sqlite, db, "trigger", ["fp_step", "fp_two"], {
      trigger: realLoadStepDeps(sqlite, db),
    });
    expect(results(out)).toEqual([
      { id: "fp_step", ok: false, reason: "processing_paused", detail: null },
      { id: "fp_two", ok: false, reason: "processing_paused", detail: null },
    ]);
  });
});

describe("bulk mark recovered: through the spine's own recorder", () => {
  const THREE = [{ id: "fp_a" }, { id: "fp_b" }, { id: "fp_c" }, RECOVERED, THEIRS];

  it("records the ones it can and names why it could not record the rest", async () => {
    const { sqlite, db } = seed(THREE);
    const out = await run(sqlite, db, "mark_recovered", [
      "fp_a",
      "fp_recovered",
      "fp_theirs",
      "fp_missing",
      "fp_b",
    ]);

    expect(results(out)).toEqual([
      { id: "fp_a", ok: true, reason: null, detail: null },
      { id: "fp_recovered", ok: false, reason: "not_active", detail: null },
      { id: "fp_theirs", ok: false, reason: "not_found", detail: null },
      { id: "fp_missing", ok: false, reason: "not_found", detail: null },
      { id: "fp_b", ok: true, reason: null, detail: null },
    ]);
    expect(statusOf(sqlite, "fp_a")).toBe("recovered");
    expect(statusOf(sqlite, "fp_theirs")).toBe("active");
  });

  it("a payment whose outcome key is ALREADY TAKEN answers already_resolved", async () => {
    // The webhook-won race: the outcomes row exists while the payment is still active. Recorded, then put back to
    // active, so the second attempt passes the status gate and dies on the shared unique index.
    const { sqlite, db } = seed([{ id: "fp_a" }]);
    await run(sqlite, db, "mark_recovered", ["fp_a"]);
    expect(outcomeRows(sqlite)).toHaveLength(1);
    runStatement(
      sqlite,
      db.update(failedPayments).set({ status: "active" }).where(eq(failedPayments.id, "fp_a")),
    );

    const out = await run(sqlite, db, "mark_recovered", ["fp_a"]);
    expect(results(out)).toEqual([
      { id: "fp_a", ok: false, reason: "already_resolved", detail: null },
    ]);
    // Still exactly one, so the rollback took the whole batch with it.
    expect(outcomeRows(sqlite)).toHaveLength(1);
  });
});

describe("bulk actions: the intent itself is gated, not just the volume", () => {
  it("refuses an intent outside the bulk set before touching anything", async () => {
    const { sqlite, db } = seed([ACTIVE_WITH_EMAIL]);
    const keys: string[] = [];
    // resend is a real dispatcher intent, so the gate is reachable.
    const out = await run(sqlite, db, "resend", ["fp_step"], { keys });

    expect(isBulkRefusal(out)).toBe(true);
    if (!isBulkRefusal(out)) return;
    expect(out.refused).toBe("unknown_intent");
    expect(keys).toHaveLength(0);
  });
});

describe("bulk actions: the ceiling refuses, it never truncates", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `fp_${i}`);

  for (const intent of BULK_ACTION_INTENTS) {
    it(`refuses one over the ceiling for ${intent}, and touches nothing`, async () => {
      const { sqlite, db } = seed([ACTIVE_WITH_EMAIL]);
      const keys: string[] = [];
      const out = await run(sqlite, db, intent, ids(BULK_ACTION_MAX_PER_SUBMISSION + 1), { keys });

      expect(isBulkRefusal(out)).toBe(true);
      if (!isBulkRefusal(out)) return;
      expect(out.refused).toBe("over_ceiling");
      expect(out.submitted).toBe(BULK_ACTION_MAX_PER_SUBMISSION + 1);
      expect(out.ceiling).toBe(BULK_ACTION_MAX_PER_SUBMISSION);
      expect(keys).toHaveLength(0);
    });
  }

  it("accepts exactly the ceiling, so the boundary is not off by one", async () => {
    const { sqlite, db } = seed([ACTIVE_WITH_EMAIL]);
    const out = await run(sqlite, db, "cancel", ids(BULK_ACTION_MAX_PER_SUBMISSION));
    expect(results(out)).toHaveLength(BULK_ACTION_MAX_PER_SUBMISSION);
  });

  it("refuses an empty submission rather than reporting a successful nothing", async () => {
    const { sqlite, db } = seed([ACTIVE_WITH_EMAIL]);
    const out = await run(sqlite, db, "cancel", []);

    expect(isBulkRefusal(out)).toBe(true);
    if (!isBulkRefusal(out)) return;
    expect(out.refused).toBe("empty");
    expect(out.submitted).toBe(0);
  });
});

describe("bulk actions: the fan-out is bounded and order-preserving", () => {
  it("never exceeds the cap and still returns results in INPUT order", async () => {
    let inFlight = 0;
    let peak = 0;
    const items = Array.from({ length: 40 }, (_, i) => i);
    const out = await mapWithConcurrency(items, BULK_ACTION_CONCURRENCY, async (n) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      // Earlier items wait longer, so completion order differs from input order.
      await new Promise((resolve) => setTimeout(resolve, n < 10 ? 4 : 0));
      inFlight -= 1;
      return n * 2;
    });

    expect(peak).toBeLessThanOrEqual(BULK_ACTION_CONCURRENCY);
    expect(peak).toBeGreaterThan(1);
    expect(out).toEqual(items.map((n) => n * 2));
  });
});

describe("bulk actions: the surface lists each item, and failures come first", () => {
  const mixed = [
    { id: "a", ok: true, reason: null, detail: null },
    { id: "b", ok: false, reason: "not_active" as const, detail: null },
    { id: "c", ok: true, reason: null, detail: "email_sent" },
    { id: "d", ok: false, reason: "step_failed" as const, detail: "retry_no_connection" },
  ];

  it("orders failures first, each group in input order", () => {
    expect(orderForDisplay(mixed).map((r) => r.id)).toEqual(["b", "d", "a", "c"]);
  });

  it("failedIds is exactly the set that stays selected", () => {
    expect(failedIds(mixed)).toEqual(["b", "d"]);
  });

  it("an outcome this intent should not produce is reported, never swallowed", () => {
    const odd = toItemResult("x", { ok: false, reason: "no_email_to_resend" });
    expect(odd).toEqual({ id: "x", ok: false, reason: "unexpected", detail: null });
  });
});

describe("bulk selection: the actionable subset is the only set an action may use", () => {
  it("drops inactive and off-page ids, so the count and the request are one set", () => {
    const page = ["active", "recovered", "active", "cancelled"].map((status, i) => ({
      id: `p${i + 1}`,
      status,
    }));
    const selected = new Set(["p1", "p2", "p3", "p4", "off_page"]);
    expect(actionableSelection(selected, page)).toEqual(["p1", "p3"]);
  });
});
