import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DAY_MS, HOUR_MS } from "~/lib/constants";

import { createInMemoryDb } from "./helpers/inmemory-db";

// An unpaid fee invoice past its due date stops new recoveries and dispute work, and paying it restarts them.

const harness = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { readOverdueInvoice } = await import("~/lib/billing/overdue");
const { queryDueRecoverySteps, queryRunnableStep } = await import("~/lib/cron/due-steps");
const { runRecoveryTick } = await import("~/lib/cron/recovery-tick");
const { redraftDisputeEvidence } = await import("~/lib/disputes/redraft.server");
const { submitOwnerApproval } = await import("~/lib/disputes/owner-approval.server");
const { DISPUTE_BILL_OVERDUE } = await import("~/lib/disputes/approval");

const NOW = new Date("2026-11-20T12:00:00Z");
const day = (n: number) => NOW.getTime() + n * DAY_MS;
const env = {} as Env;

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];

/** Account "a" with one invoice sent 10 days ago, so it fell overdue 3 days ago. */
beforeEach(() => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  sqlite.exec("INSERT INTO accounts (id, name, created_at) VALUES ('a', 'Acme', 1), ('b', 'B', 1)");
  sqlite
    .prepare(
      "INSERT INTO billing_invoices (id, account_id, currency, period_start, period_end, status, total_cents, stripe_invoice_id, stripe_invoice_url, idempotency_key, created_at, finalized_at) VALUES ('inv', 'a', 'usd', 1, 2, 'finalized', 500, 'in_fee', 'https://pay.test/in_fee', 'k', ?, ?)",
    )
    .run(day(-10), day(-10));
});

const setInvoice = (set: string) => sqlite.exec(`UPDATE billing_invoices SET ${set}`);

/** A failed payment with steps at 0, 3, and 7 days after it failed. */
function failedPayment(id: string, accountId: string, failedAt: number) {
  sqlite
    .prepare(
      "INSERT INTO failed_payments (id, account_id, stripe_event_id, stripe_invoice_id, stripe_customer_id, customer_email, amount_cents, currency, decline_category, status, detected_at, kind) VALUES (?, ?, ?, ?, 'cus', 'c@example.com', 4900, 'usd', 'soft', 'active', ?, 'invoice')",
    )
    .run(id, accountId, `evt_${id}`, `in_${id}`, failedAt);
  [0, 3, 7].forEach((d, i) =>
    sqlite
      .prepare(
        "INSERT INTO recovery_steps (id, failed_payment_id, account_id, step_type, step_number, scheduled_at) VALUES (?, ?, ?, 'email_day1', ?, ?)",
      )
      .run(`${id}_${i + 1}`, id, accountId, i + 1, failedAt + d * DAY_MS),
  );
}

const dueIds = async (at: Date) => (await queryDueRecoverySteps(env, at)).map((r) => r.stepId);
const schedule = (id: string) =>
  (
    sqlite
      .prepare(
        "SELECT scheduled_at AS at FROM recovery_steps WHERE failed_payment_id = ? ORDER BY 1",
      )
      .all(id) as { at: number }[]
  ).map((r) => r.at);
const tick = (at: Date) => {
  vi.useFakeTimers({ toFake: ["Date"], now: at });
  return runRecoveryTick(env, { query: async () => [] }).finally(() => vi.useRealTimers());
};

describe("which invoice counts as overdue", () => {
  const overdue = (at = NOW) => readOverdueInvoice(db, "a", at);

  it("one unpaid more than 7 days after it was sent, until it is paid", async () => {
    expect(await overdue()).toEqual({ payUrl: "https://pay.test/in_fee" });
    expect(await overdue(new Date(day(-3) - 1))).toBeNull();
    expect(await readOverdueInvoice(db, "b", NOW)).toBeNull();
    for (const status of ["payment_failed", "uncollectible", "gave_up"]) {
      setInvoice(`status = '${status}'`);
      expect(await overdue(), status).not.toBeNull();
    }
    for (const status of ["paid", "void", "draft"]) {
      setInvoice(`status = '${status}'`);
      expect(await overdue(), status).toBeNull();
    }
  });

  it("never one the merchant was not sent, or on an exempt account", async () => {
    setInvoice("status = 'gave_up', stripe_invoice_id = null");
    expect(await overdue()).toBeNull();
    setInvoice("status = 'finalized', stripe_invoice_id = 'in_fee'");
    sqlite.exec("UPDATE accounts SET billing_exempt = 1 WHERE id = 'a'");
    expect(await overdue()).toBeNull();
  });
});

describe("recoveries", () => {
  it("holds a payment that failed while the bill was overdue; earlier ones and other accounts run", async () => {
    failedPayment("before", "a", day(-4));
    failedPayment("during", "a", day(-1));
    failedPayment("other", "b", day(-1));
    expect((await dueIds(NOW)).sort()).toEqual(["before_1", "before_2", "other_1"]);
    expect(await queryRunnableStep(db, "a", "during_1")).toBeNull();
  });

  it("starts the held one from its first step once the bill is paid, its days between steps unchanged", async () => {
    failedPayment("during", "a", day(-1));
    failedPayment("other", "b", day(-1));
    const later = new Date(day(20));
    await tick(later);
    const at = later.getTime();
    expect(schedule("during")).toEqual([at, at + 3 * DAY_MS, at + 7 * DAY_MS]);
    expect(schedule("other")).toEqual([day(-1), day(2), day(6)]);

    setInvoice("status = 'paid'");
    const paid = new Date(at + HOUR_MS);
    expect((await dueIds(paid)).filter((id) => id.startsWith("during"))).toEqual(["during_1"]);
    await tick(paid);
    expect(schedule("during")[0]).toBe(at);
  });
});

describe("disputes", () => {
  const dispute = (createdAt: number) => ({
    id: "d",
    stripeDisputeId: "dp",
    stripeChargeId: "ch",
    stripeCustomerId: null,
    stripePaymentIntentId: null,
    stripeConnectionId: "conn",
    amountCents: 5000,
    currency: "usd",
    reason: "fraudulent",
    state: "pending_review",
    createdAt: new Date(createdAt),
  });
  const submit = (createdAt: number) =>
    submitOwnerApproval(
      db,
      env,
      "a",
      {
        dispute: { ...dispute(createdAt), stripeConnectionId: null },
        evidence: [],
      } as never,
      { userId: "u", email: "o@example.com" },
    );

  it("neither drafts nor submits one opened while the bill is overdue, until it is paid", async () => {
    expect(await redraftDisputeEvidence(env, "a", dispute(day(-1)), [], NOW)).toBe("bill_overdue");
    expect(await submit(day(-1))).toMatchObject({
      ok: false,
      error: DISPUTE_BILL_OVERDUE,
    });
    // Past the bill check, each of these stops at the missing Stripe connection instead.
    const noConnection = {
      ok: false,
      error: "No connected Stripe account for this dispute.",
    };
    expect(await submit(day(-4))).toMatchObject(noConnection);
    setInvoice("status = 'paid'");
    expect(await submit(day(-1))).toMatchObject(noConnection);
  });
});
