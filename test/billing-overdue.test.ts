import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DAY_MS, HOUR_MS } from "~/lib/constants";

import { createInMemoryDb } from "./helpers/inmemory-db";

// An unpaid fee invoice past its due date stops new recoveries and dispute work, and paying it restarts them.

const harness = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("~/lib/money/execute", async () => ({
  executeMoneyWrite: (await import("./helpers/inmemory-db")).moneyWriteOn(
    () => harness.db,
    () => new Set<string>(),
  ),
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

// What a dispute reads and drafts from Stripe and the model.
vi.mock("~/lib/disputes/context.server", () => ({
  readDisputeIntake: async () => ({
    evidence: [{ fieldName: "uncategorized_text", fieldValue: "Drafted." }],
  }),
}));

const { readOverdueInvoice } = await import("~/lib/billing/overdue");
const { queryDueRecoverySteps, queryRunnableStep } = await import("~/lib/cron/due-steps");
const { runRecoveryTick } = await import("~/lib/cron/recovery-tick");
const { loadAlsoDue } = await import("~/lib/cron/due-together");
const { writeAttempt } = await import("~/lib/billing/charge-attempt");
const { draftDisputesHeldFor, redraftDisputeEvidence } =
  await import("~/lib/disputes/redraft.server");
const { submitOwnerApproval } = await import("~/lib/disputes/owner-approval.server");
const { DISPUTE_BILL_OVERDUE, EVIDENCE_CHANGED } = await import("~/lib/disputes/approval");

const NOW = new Date("2026-11-20T12:00:00Z");
const day = (n: number) => NOW.getTime() + n * DAY_MS;
const env = {} as Env;

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];

/** Account "a" with one invoice sent 10 days ago, so it fell overdue 3 days ago. */
beforeEach(() => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  sqlite.exec(
    "INSERT INTO accounts (id, name, created_at, live_sends_enabled) VALUES ('a', 'Acme', 1, 1), ('b', 'B', 1, 1)",
  );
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

  it("one the monthly retry sent, from the day it was sent", async () => {
    const attempt = (at: Date) =>
      writeAttempt(env, { id: "inv", accountId: "a" } as never, {
        status: "finalized",
        stripeInvoiceId: "in_fee",
        hostedInvoiceUrl: null,
        attemptCount: 1,
        now: at,
      });
    setInvoice("status = 'draft', finalized_at = null");
    await attempt(new Date(day(-9)));
    await attempt(NOW);
    expect(await overdue(new Date(day(-2)))).toBeNull();
    expect(await overdue()).not.toBeNull();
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
  it("leaves a held payment out of the email about the customer's earlier one", async () => {
    failedPayment("before", "a", day(-4));
    failedPayment("during", "a", day(-1));
    sqlite.exec(
      "INSERT INTO stripe_connections (id, account_id, stripe_user_id, is_primary, connected_at, created_at) VALUES ('conn', 'a', 'acct', 1, 1, 1); UPDATE failed_payments SET stripe_connection_id = 'conn'",
    );
    const listed = async () =>
      (
        await loadAlsoDue(
          env,
          { accountId: "a", failedPaymentId: "before", customerEmail: "c@example.com" },
          { stripeConnectionId: "conn", stripeCustomerId: "cus" },
          NOW,
        )
      ).map((p) => p.failedPaymentId);
    expect(await listed()).toEqual([]);
    setInvoice("status = 'paid'");
    expect(await listed()).toEqual(["during"]);
  });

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
  const submit = (createdAt: number, shown: string | null = null) =>
    submitOwnerApproval(
      db,
      env,
      "a",
      {
        dispute: { ...dispute(createdAt), stripeConnectionId: null },
        evidence: [],
      } as never,
      { userId: "u", email: "o@example.com" },
      shown,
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

  it.each(["", "an-older-hash"])(
    "submits nothing when the page sent the hash %j",
    async (shown) => {
      expect(await submit(day(-4), shown)).toMatchObject({ ok: false, error: EVIDENCE_CHANGED });
    },
  );

  it("drafts the ones that arrived meanwhile when the monthly retry collects the bill, and leaves written ones alone", async () => {
    const add = (id: string, createdAt: number, narrative?: string) => {
      sqlite
        .prepare(
          "INSERT INTO disputes (id, account_id, stripe_connection_id, stripe_dispute_id, stripe_charge_id, amount_cents, currency, reason, status, state, created_at) VALUES (?, 'a', 'conn', ?, 'ch', 5000, 'usd', 'fraudulent', 'needs_response', 'pending_review', ?)",
        )
        .run(id, `dp_${id}`, createdAt);
      if (narrative)
        sqlite
          .prepare(
            "INSERT INTO dispute_evidence (id, dispute_id, account_id, field_name, field_value, created_at) VALUES (?, ?, 'a', 'uncategorized_text', ?, 1)",
          )
          .run(`ev_${id}`, id, narrative);
    };
    sqlite.exec(
      "INSERT INTO stripe_connections (id, account_id, stripe_user_id, is_primary, connected_at, created_at) VALUES ('conn', 'a', 'acct', 1, 1, 1)",
    );
    add("before", day(-4));
    add("during", day(-1));
    add("written", day(-1), "The merchant's own.");
    const drafts = () =>
      sqlite
        .prepare("SELECT dispute_id AS d, field_value AS v FROM dispute_evidence ORDER BY 1")
        .all();
    const written = { d: "written", v: "The merchant's own." };

    await draftDisputesHeldFor(env, "a", "inv", NOW);
    expect(drafts()).toEqual([written]);
    await writeAttempt(env, { id: "inv", accountId: "a" } as never, {
      status: "paid",
      stripeInvoiceId: "in_fee",
      hostedInvoiceUrl: null,
      attemptCount: 1,
      now: NOW,
    });
    expect(drafts()).toEqual([{ d: "during", v: "Drafted." }, written]);
  });
});
