import type Database from "better-sqlite3";
import type Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DisputeSubmissionContext, DisputeSubmitter } from "~/lib/disputes/submission";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection } from "./helpers/seed";

// Inside 24 hours of the deadline, an unsubmitted dispute on an account with auto-submit on is
// submitted through the approval gate, and nothing else is.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  seen: new Set<string>(),
  sent: [] as { to: string; subject: string; html: string }[],
  submitted: [] as unknown[],
  /** What reaching the connection does before Stripe can be asked, and what Stripe already holds. */
  submitError: null as Error | null,
  onSubmit: null as (() => void) | null,
  atStripe: null as DisputeSubmitter | null,
  drafts: 0,
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/money/execute", async () => ({
  executeMoneyWrite: (await import("./helpers/inmemory-db")).moneyWriteOn(
    () => harness.db,
    () => harness.seen,
  ),
}));

// Stripe's side of the one submission path, recorded instead of called.
vi.mock("~/lib/disputes/submission", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/disputes/submission")>()),
  submitDisputeEvidence: async (_env: Env, ctx: DisputeSubmissionContext) => {
    if (harness.submitError) throw harness.submitError;
    harness.submitted.push(ctx);
    harness.onSubmit?.();
    return { ok: true };
  },
  disputeSubmitterAtStripe: async () => harness.atStripe,
}));

// Drafting reads Stripe and asks the model; here it always comes to nothing.
vi.mock("~/lib/disputes/redraft.server", () => ({
  redraftDisputeEvidence: async () => {
    harness.drafts++;
    return "nothing_new";
  },
}));

const { applyDisputeSettings, applyDisputesEnabled } = await import("~/lib/settings/apply.server");
const { processConnectedWebhook } = await import("~/lib/webhooks/process");
const { CRON_JOBS } = await import("~/lib/cron/registry");
const { DISPUTE_REMINDERS_CRON_NAME } = await import("~/lib/cron/dispute-reminders");

const NOW = new Date("2026-11-10T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const OPTED_IN_AT = new Date("2026-11-01T09:00:00Z");

const env = {
  BETTER_AUTH_URL: "https://foxhoundapp.test",
  EMAIL: {
    send: async (m: { to: string; subject: string; html: string }) => {
      harness.sent.push(m);
      return { id: `msg_${harness.sent.length}` };
    },
  },
} as unknown as Env;

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];

beforeEach(() => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  harness.seen = new Set();
  harness.sent = [];
  harness.submitted = [];
  harness.submitError = null;
  harness.onSubmit = null;
  harness.atStripe = null;
  harness.drafts = 0;
});

/** An account with a connection, auto-submit set through the settings writer
 *  (the only way it is set), so the opt-in is recorded as a merchant makes it. */
async function seedAccount(id: string, opts: { autoSubmit: boolean; paused?: boolean }) {
  addAccount(sqlite, {
    id,
    notificationEmail: `ops@${id}.test`,
    processingPaused: opts.paused,
    liveSendsEnabled: true,
  });
  addConnection(sqlite, { accountId: id });
  await applyDisputeSettings(
    db,
    id,
    { productDescription: "Candles", shipsPhysical: false, autoSubmit: opts.autoSubmit },
    { userId: `user_${id}`, email: `owner@${id}.test`, now: OPTED_IN_AT },
  );
}

function seedDispute(id: string, accountId: string, hoursLeft: number) {
  sqlite
    .prepare(
      "INSERT INTO disputes (id, account_id, stripe_connection_id, stripe_dispute_id, stripe_charge_id, customer_name, amount_cents, currency, reason, status, state, evidence_deadline, created_at) VALUES (?, ?, ?, ?, 'ch', 'Jane Buyer', 5000, 'usd', 'fraudulent', 'needs_response', 'pending_review', ?, 1000)",
    )
    .run(id, accountId, `conn_${accountId}`, `dp_${id}`, NOW.getTime() + hoursLeft * HOUR);
  sqlite
    .prepare(
      "INSERT INTO dispute_evidence (id, dispute_id, account_id, field_name, field_value, created_at) VALUES (?, ?, ?, 'uncategorized_text', 'Delivered and used.', 1000)",
    )
    .run(`ev_${id}`, id, accountId);
}

async function tick(at = NOW) {
  const job = CRON_JOBS.find((j) => j.name === DISPUTE_REMINDERS_CRON_NAME)!;
  vi.useFakeTimers({ toFake: ["Date"], now: at });
  try {
    return await job.handler(env, { runId: null } as never);
  } finally {
    vi.useRealTimers();
  }
}

describe("auto-submit fires inside 24 hours, only on a standing opt-in, through the approval gate", () => {
  it("submits the opted-in account's due dispute and nothing else", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await seedAccount("on", { autoSubmit: true });
    await seedAccount("off", { autoSubmit: false });
    await seedAccount("paused", { autoSubmit: true, paused: true });
    await seedAccount("disabled", { autoSubmit: true });
    await applyDisputesEnabled(db, "disabled", { enabled: false });

    seedDispute("due", "on", 10);
    seedDispute("early", "on", 30); // outside the 24 hours
    seedDispute("past", "on", -1); // deadline gone
    seedDispute("off_due", "off", 10);
    seedDispute("paused_due", "paused", 10);
    seedDispute("disabled_due", "disabled", 10);

    await tick();

    // Stripe was asked once, for the one due dispute, with its staged evidence.
    expect(harness.submitted).toEqual([
      expect.objectContaining({
        stripeDisputeId: "dp_due",
        evidence: { uncategorized_text: "Delivered and used." },
      }),
    ]);

    // The approval row names the merchant who opted in, and when.
    const approvals = sqlite
      .prepare(
        "SELECT dispute_id AS d, approved_by_user_id AS u, approved_by_email AS e, standing_opt_in_at AS optIn FROM dispute_approvals",
      )
      .all();
    expect(approvals).toEqual([
      { d: "due", u: "user_on", e: "owner@on.test", optIn: OPTED_IN_AT.getTime() },
    ]);

    // Submitted as Foxhound's, which is what billing reads.
    const states = sqlite
      .prepare("SELECT id, state, submitted_at AS at, submitted_by AS by FROM disputes ORDER BY id")
      .all() as { id: string; state: string; at: number | null; by: string | null }[];
    expect(states.find((s) => s.id === "due")).toEqual({
      id: "due",
      state: "submitted",
      at: NOW.getTime(),
      by: "foxhound_auto",
    });
    expect(
      states
        .filter((s) => s.id !== "due")
        .every((s) => s.at === null && s.state === "pending_review"),
    ).toBe(true);

    expect(
      sqlite
        .prepare(
          "SELECT event_type AS t, outcome AS o FROM outcomes WHERE event_type LIKE 'dispute_auto%'",
        )
        .all(),
    ).toEqual([{ t: "dispute_auto_submitted", o: "submitted" }]);
    const notice = harness.sent.find((m) => m.subject === "Dispute response submitted: $50.00");
    expect(notice?.to).toBe("ops@on.test");
    // The 1-day reminder on the dispute still outside the window says so.
    const reminder = harness.sent.find(
      (m) => m.to === "ops@on.test" && m.subject.startsWith("URGENT"),
    );
    expect(reminder?.html).toContain("Auto-submit is on. We will submit at the 24-hour mark");

    // The next tick finds nothing left to submit.
    vi.useFakeTimers({ toFake: ["Date"] });
    await tick();
    expect(harness.submitted).toHaveLength(1);
  });

  it("leaves a dispute opened while the merchant's bill was overdue until the bill is paid", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await seedAccount("on", { autoSubmit: true });
    // Sent 8 days before the dispute was opened, so a day overdue by then.
    sqlite.exec(
      "INSERT INTO billing_invoices (id, account_id, currency, period_start, period_end, status, stripe_invoice_id, idempotency_key, created_at, finalized_at) VALUES ('inv', 'on', 'usd', 1, 2, 'finalized', 'in_fee', 'k', 1, 1)",
    );
    const opened = 8 * 24 * HOUR;
    seedDispute("due", "on", 10);
    seedDispute("tomorrow", "on", 30);
    sqlite.prepare("UPDATE disputes SET created_at = ?").run(opened);

    await tick();
    expect(harness.submitted).toEqual([]);
    const reminder = harness.sent.find((m) => m.subject.startsWith("URGENT"));
    expect(reminder?.html).toContain("Your Foxhound bill is overdue");

    sqlite.exec("UPDATE billing_invoices SET status = 'paid'");
    vi.useFakeTimers({ toFake: ["Date"] });
    await tick();
    expect(harness.submitted).toHaveLength(1);
  });

  it("emails the merchant once when the submission is refused, and tries again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await seedAccount("on", { autoSubmit: true });
    seedDispute("due", "on", 10);
    // A file the merchant approved that cannot be read: nothing goes to Stripe.
    sqlite
      .prepare(
        "INSERT INTO dispute_evidence (id, dispute_id, account_id, field_name, field_value, created_at) VALUES ('ev_file', 'due', 'on', 'file_upload', 'on/due/gone.pdf', 1000)",
      )
      .run();

    await tick();
    vi.useFakeTimers({ toFake: ["Date"] });
    await tick();

    expect(harness.submitted).toEqual([]);
    expect(sqlite.prepare("SELECT count(*) AS n FROM dispute_approvals").get()).toEqual({ n: 0 });
    const failed = harness.sent.filter((m) => m.subject.includes("not submitted"));
    expect(failed).toHaveLength(1);
    expect(failed[0]!.html).toContain("Nothing was submitted.");
  });

  const MINUTES_LATER = new Date(NOW.getTime() + HOUR / 2);

  it("emails the merchant when the run dies part way, and a later run finishes the submission", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await seedAccount("on", { autoSubmit: true });
    seedDispute("due", "on", 10);
    harness.submitError = new Error("the network went away");
    await tick();
    expect(sqlite.prepare("SELECT count(*) AS n FROM dispute_approvals").get()).toEqual({ n: 1 });
    expect(harness.sent.filter((m) => m.subject.includes("not submitted"))).toHaveLength(1);

    harness.submitError = null;
    // Seconds later it could still be on its way to Stripe, so it is left alone.
    await tick();
    expect(harness.submitted).toEqual([]);
    await tick(MINUTES_LATER);
    expect(harness.submitted).toHaveLength(1);
    expect(sqlite.prepare("SELECT state FROM disputes").get()).toEqual({ state: "submitted" });
  });

  it.each(["foxhound", "elsewhere"] as const)(
    "after a run that died, Stripe's webhook says it holds a submission, made by: %s",
    async (submitter) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      await seedAccount("on", { autoSubmit: true });
      seedDispute("due", "on", 10);
      harness.submitError = new Error("timed out");
      await tick();
      harness.atStripe = submitter;
      const created = Math.floor(NOW.getTime() / 1000) + 60;
      const updated = {
        id: "evt_updated",
        type: "charge.dispute.updated",
        account: "acct_stripe_on",
        livemode: true,
        created,
        data: {
          object: {
            id: "dp_due",
            charge: "ch",
            amount: 5000,
            currency: "usd",
            reason: "fraudulent",
            status: "under_review",
            evidence: {},
            evidence_details: { has_evidence: true, submission_count: 1, due_by: created + 36_000 },
            balance_transactions: [],
          },
        },
      } as unknown as Stripe.Event;
      expect(await processConnectedWebhook(env, updated, NOW)).toEqual({ status: "applied" });
      await tick(MINUTES_LATER);
      expect(harness.submitted).toEqual([]);
      const ours = submitter === "foxhound";
      // Only Foxhound's own carries the marker billing reads, and only it is reported as sent.
      expect(
        sqlite.prepare("SELECT submitted_at AS at, submitted_by AS by FROM disputes").get(),
      ).toEqual(ours ? { at: NOW.getTime(), by: "foxhound_auto" } : { at: null, by: null });
      expect(sqlite.prepare("SELECT count(*) AS n FROM dispute_approvals").get()).toEqual({
        n: ours ? 1 : 0,
      });
      expect(harness.sent.filter((m) => m.subject.includes("response submitted"))).toHaveLength(
        ours ? 1 : 0,
      );
    },
  );

  it("leaves a dispute whose merchant turned auto-submit off while the run was sending another", async () => {
    await seedAccount("first", { autoSubmit: true });
    await seedAccount("second", { autoSubmit: true });
    seedDispute("sooner", "first", 5);
    seedDispute("later", "second", 10);
    harness.onSubmit = () =>
      sqlite.exec("UPDATE accounts SET dispute_auto_submit = 0 WHERE id = 'second'");
    await tick();
    expect(harness.submitted).toHaveLength(1);
    expect(sqlite.prepare("SELECT state FROM disputes WHERE id = 'later'").get()).toEqual({
      state: "pending_review",
    });
  });

  it("finishes a merchant's own approval that never reached Stripe as theirs, not as automatic", async () => {
    await seedAccount("on", { autoSubmit: true });
    seedDispute("due", "on", 10);
    sqlite
      .prepare(
        "INSERT INTO dispute_approvals (id, dispute_id, account_id, approved_by_user_id, approved_by_email, evidence_version_hash, approved_at) VALUES ('ap', 'due', 'on', 'user_member', 'member@on.test', 'h', ?)",
      )
      .run(NOW.getTime() - HOUR);
    await tick();
    expect(harness.submitted).toHaveLength(1);
    expect(sqlite.prepare("SELECT submitted_by AS by FROM disputes").get()).toEqual({
      by: "member@on.test",
    });
    expect(harness.sent.filter((m) => m.subject.includes("response submitted"))).toEqual([]);
  });

  it("emails the merchant when the Stripe account is gone", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await seedAccount("on", { autoSubmit: true });
    seedDispute("due", "on", 10);
    sqlite.exec("UPDATE stripe_connections SET stripe_access_token = NULL");
    await tick();
    const [mail] = harness.sent.filter((m) => m.subject.includes("not submitted"));
    expect(mail?.html).toContain("No connected Stripe account");
  });

  it("waits two hours for a written response, then submits what there is", async () => {
    await seedAccount("on", { autoSubmit: true });
    seedDispute("due", "on", 23);
    sqlite.exec("UPDATE dispute_evidence SET field_name = 'customer_name'");
    await tick();
    expect(harness.submitted).toEqual([]);
    await tick(new Date(NOW.getTime() + 2 * HOUR));
    expect(harness.drafts).toBe(2);
    expect(harness.submitted).toHaveLength(1);
  });
});
