import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection, addFailedPayment } from "./helpers/seed";
import { blockText, type WordsBlock } from "./helpers/email-words";

// The weekly digest cron: rolling seven-day window, NULL digest_enabled is off, one digest per account per week.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  jobs: [] as Record<string, unknown>[],
  outcome: { status: "sent" } as { status: string },
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/email/dispatch", () => ({
  processEmailJob: async (_env: unknown, job: Record<string, unknown>) => {
    harness.jobs.push(job);
    return harness.outcome;
  },
}));

const { runWeeklyDigest, queryDigestAccounts, collectDigestNumbers, DIGEST_WINDOW_MS } =
  await import("~/lib/cron/digest");

/** The words of a digest's blocks, one line each, for a containment check. */
function words(blocks: WordsBlock[]): string {
  return blocks.map((b) => [blockText(b), b.label, b.url].filter(Boolean).join(" ")).join("\n");
}

const ACCOUNT = "acct_1";
// A Monday, so the fixture reads the way the cron actually fires.
const NOW = new Date("2026-11-02T08:00:00Z");
const INSIDE = new Date(NOW.getTime() - 3 * 24 * 60 * 60 * 1000);
const OUTSIDE = new Date(NOW.getTime() - DIGEST_WINDOW_MS - 60_000);
const env = {
  ENCRYPTION_KEY: "ab".repeat(32),
  BETTER_AUTH_URL: "https://foxhoundapp.test",
} as unknown as Env;

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];

beforeEach(() => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  harness.jobs = [];
  harness.outcome = { status: "sent" };
  seedAccount(ACCOUNT);
});

function seedAccount(accountId: string): void {
  addAccount(sqlite, { id: accountId, digestEnabled: true, notificationEmail: "owner@acme.test" });
  addConnection(sqlite, { accountId, senderName: "Teamflow" });
}

function seedFailed(id: string, at: Date, amountCents = 5000, status = "active"): void {
  addFailedPayment(sqlite, { id, accountId: ACCOUNT, amountCents, status, detectedAt: at });
}

function seedRecovered(id: string, at: Date, cents = 5000, currency = "usd"): void {
  seedFailed(`fp_${id}`, at, cents, "recovered");
  sqlite
    .prepare(
      "INSERT INTO recovered_payments (id, account_id, failed_payment_id, amount_cents, currency, recovery_method, recovered_at) VALUES (?, ?, ?, ?, ?, 'stripe_retry', ?)",
    )
    .run(id, ACCOUNT, `fp_${id}`, cents, currency, at.getTime());
}

describe("currency resolution", () => {
  it("an empty total and a customer's MRR read in the account's currency, whatever was paid this week", async () => {
    const windowStart = new Date(NOW.getTime() - DIGEST_WINDOW_MS);
    seedRecovered("r_eur", INSIDE, 4000, "eur");
    expect((await collectDigestNumbers(db, ACCOUNT, windowStart)).currency).toBe("usd");
    sqlite.prepare("UPDATE accounts SET currency = 'JPY' WHERE id = ?").run(ACCOUNT);
    expect((await collectDigestNumbers(db, ACCOUNT, windowStart)).currency).toBe("jpy");
  });
});

describe("who is eligible", () => {
  it("an account with no notification email is skipped", async () => {
    sqlite.prepare("UPDATE accounts SET notification_email = NULL WHERE id = ?").run(ACCOUNT);
    expect(await queryDigestAccounts(db)).toEqual([]);
  });

  it.each([null, 0])("an account whose digest_enabled is %s is skipped", async (value) => {
    sqlite.prepare("UPDATE accounts SET digest_enabled = ? WHERE id = ?").run(value, ACCOUNT);
    expect(await queryDigestAccounts(db)).toEqual([]);
  });

  it("an account whose only connection is disconnected is skipped", async () => {
    sqlite
      .prepare("UPDATE stripe_connections SET disconnected_at = 2000 WHERE account_id = ?")
      .run(ACCOUNT);
    expect(await queryDigestAccounts(db)).toEqual([]);
  });
});

describe("a soft-deleted recovery", () => {
  it("is not counted in the digest's recovered revenue", async () => {
    seedRecovered("r_kept", INSIDE, 4000);
    seedRecovered("r_gone", INSIDE, 9000);
    sqlite.prepare("UPDATE recovered_payments SET deleted_at = ? WHERE id = 'r_gone'").run(1000);

    const n = await collectDigestNumbers(db, ACCOUNT, new Date(NOW.getTime() - DIGEST_WINDOW_MS));

    expect(n.totalRecovered).toBe(1);
    expect(n.recoveredRevenue).toEqual([{ currency: "usd", cents: 4000 }]);
  });
});

describe("the numbers come from the week", () => {
  it("counts and sums only what is inside the rolling window", async () => {
    seedFailed("f_in", INSIDE, 10000);
    seedFailed("f_out", OUTSIDE, 99999);
    seedRecovered("r_in", INSIDE, 4000);

    const n = await collectDigestNumbers(db, ACCOUNT, new Date(NOW.getTime() - DIGEST_WINDOW_MS));

    // f_in plus the failed row seedRecovered creates, never f_out.
    expect(n.totalFailed).toBe(2);
    expect(n.atRiskRevenue).toEqual([{ currency: "usd", cents: 10000 }]);
    expect(n.totalRecovered).toBe(1);
    expect(n.recoveredRevenue).toEqual([{ currency: "usd", cents: 4000 }]);
  });

  it("rates and counts at risk only the week's own failures, whatever else was paid in it", async () => {
    seedFailed("f_active", INSIDE, 100);
    seedFailed("f_waiting", INSIDE, 20, "waiting");
    seedFailed("f_stripe", INSIDE, 3, "stripe_retrying");
    seedFailed("f_stopped", INSIDE, 5000, "cancelled");
    seedFailed("f_lost", INSIDE, 5000, "failed_unrecovered");
    for (const id of ["r1", "r2", "r3"]) {
      seedRecovered(id, INSIDE);
      sqlite
        .prepare("UPDATE failed_payments SET detected_at = ? WHERE id = ?")
        .run(OUTSIDE.getTime(), `fp_${id}`);
    }

    const n = await collectDigestNumbers(db, ACCOUNT, new Date(NOW.getTime() - DIGEST_WINDOW_MS));

    expect(n).toMatchObject({ totalFailed: 5, totalRecovered: 3, recoveredOfFailed: 0 });
    expect(n.atRiskRevenue).toEqual([{ currency: "usd", cents: 123 }]);
  });

  it("counts an email only when it mailed the customer", async () => {
    seedFailed("f_mail", INSIDE);
    const step = sqlite.prepare(
      "INSERT INTO recovery_steps (id, account_id, failed_payment_id, step_type, step_number, scheduled_at, executed_at, result, attempt_count) VALUES (?, ?, 'f_mail', 'email_day1', ?, 1000, ?, ?, 0)",
    );
    // A send that failed and one held because the account's emails are off mailed no one.
    const results = ["email_sent", null, "email_failed", "email_skipped_sends_off"];
    for (const [i, result] of results.entries()) {
      step.run(`s_${i}`, ACCOUNT, i + 1, INSIDE.getTime(), result);
    }

    const n = await collectDigestNumbers(db, ACCOUNT, new Date(NOW.getTime() - DIGEST_WINDOW_MS));

    expect(n.emailsSent).toBe(2);
  });

  it("active sequences are current state, not this week's", async () => {
    seedFailed("f_old_active", OUTSIDE, 100, "active");

    const n = await collectDigestNumbers(db, ACCOUNT, new Date(NOW.getTime() - DIGEST_WINDOW_MS));

    // Outside the window for the detected count, but still an active sequence.
    expect(n.totalFailed).toBe(0);
    expect(n.activeCount).toBe(1);
  });
});

describe("one digest per account per week", () => {
  it("an active week sends one digest with the rendered figures", async () => {
    seedFailed("f1", INSIDE, 10000);
    seedRecovered("r1", INSIDE, 5000);

    const result = await runWeeklyDigest(env, NOW);

    expect(result).toMatchObject({ sent: 1, skipped: 0 });
    expect(harness.jobs).toHaveLength(1);
    const job = harness.jobs[0];
    expect(job.to).toBe("owner@acme.test");
    expect(job.template).toBe("weekly_digest");
    expect(job.audience).toBe("digest");
    // Two failed rows (f1 and seedRecovered's), one recovered: 50%.
    const body = words(job.blocks as { text?: string }[]);
    expect(body).toContain("Recovery rate: 50%");
    expect(body).toContain("Revenue recovered: $50.00");
  });
});

describe("the digest does not skip itself", () => {
  // Fixture dates are absolute, not derived from the window constant.
  it("last Monday's send, written 90 seconds after last Monday's run began, does not claim this Monday", async () => {
    sqlite
      .prepare(
        "INSERT INTO email_sends (id, account_id, template, status, created_at) VALUES ('es_last', ?, 'weekly_digest', 'sent', ?)",
      )
      .run(ACCOUNT, new Date("2026-10-26T08:01:30Z").getTime());

    const result = await runWeeklyDigest(env, new Date("2026-11-02T08:00:00Z"));

    expect(result.outcomes).toEqual([{ accountId: ACCOUNT, status: "sent" }]);
    expect(harness.jobs).toHaveLength(1);
  });
});
