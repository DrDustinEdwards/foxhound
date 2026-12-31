import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb, runStatement } from "./helpers/inmemory-db";

// The merchant's Resend sends the customer the newest executed email step's stored subject and body
// again, from the payment's own connection. Assertions read the message as it reaches env.EMAIL.send.

interface SentMessage {
  from: { email: string; name: string };
  to: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  headers?: Record<string, string>;
}

const harness = vi.hoisted(() => ({
  db: null as unknown,
  sent: [] as SentMessage[],
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { dispatchManualAction } = await import("~/lib/recovery/manual-actions.server");
const { resendDepsFor } = await import("~/lib/recovery/manual-action-deps.server");
type ManualActionCommit = import("~/lib/recovery/manual-actions.server").ManualActionCommit;

const BASE = "https://foxhound.example.com";
const ACCOUNT = "acct_e9";
const FP = "fp_e9";
const CUSTOMER = "buyer@example.com";
const SUBJECT = "Quick note about your Acme payment";
const BODY =
  "<p>Hi Jane,</p><p>Your last payment of $99.00 did not go through.</p>" +
  '<p><a href="https://foxhound.example.com/e/c/stored-click-token">Update payment method</a></p>' +
  "<p>Thanks,<br>Acme</p>";

const env = {
  ENCRYPTION_KEY: "ab".repeat(32),
  BETTER_AUTH_URL: BASE,
  EMAIL: {
    send: async (m: SentMessage) => {
      harness.sent.push(m);
      return { id: "msg_e9" };
    },
  },
} as unknown as Env;

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];

function seed(
  opts: { senderName?: string | null; replyTo?: string | null; status?: string } = {},
): void {
  sqlite
    .prepare(
      "INSERT INTO accounts (id, name, created_at, notification_email, live_sends_enabled) VALUES (?, 'Acme', 1000, 'ops@example.com', 1)",
    )
    .run(ACCOUNT);
  sqlite
    .prepare(
      "INSERT INTO stripe_connections (id, account_id, stripe_user_id, is_primary, stripe_access_token, sender_name, reply_to_email, connected_at, created_at) VALUES ('c_e9', ?, 'acct_s_e9', 1, 'cipher', ?, ?, 1000, 1000)",
    )
    .run(ACCOUNT, opts.senderName === undefined ? "Acme" : opts.senderName, opts.replyTo ?? null);
  sqlite
    .prepare(
      "INSERT INTO failed_payments (id, account_id, stripe_event_id, stripe_invoice_id, stripe_customer_id, customer_email, customer_name, amount_cents, currency, decline_category, status, detected_at, stripe_connection_id) VALUES (?, ?, 'evt_e9', 'in_e9', 'cus_e9', ?, 'Jane Buyer', 9900, 'usd', 'soft', ?, 1000, 'c_e9')",
    )
    .run(FP, ACCOUNT, CUSTOMER, opts.status ?? "active");
  // Two executed email steps: the newer one (day 3) is the one to resend.
  const step = sqlite.prepare(
    "INSERT INTO recovery_steps (id, account_id, failed_payment_id, step_type, step_number, scheduled_at, executed_at, result, ai_subject, ai_body_html, attempt_count) VALUES (?, ?, ?, ?, ?, 1000, ?, 'email_sent', ?, ?, 1)",
  );
  const sentAt = NOW.getTime() - 2 * 86_400_000;
  step.run("step_d1", ACCOUNT, FP, "email_day1", 1, sentAt, "Older subject", "<p>Older body.</p>");
  step.run("step_d3", ACCOUNT, FP, "email_day3", 2, sentAt + 1000, SUBJECT, BODY);
}

const commit: ManualActionCommit = async (_accountId, _key, build) => {
  const batch = build(db);
  sqlite.transaction(() => {
    for (const statement of batch) runStatement(sqlite, statement);
  })();
  return { applied: true };
};

const unusedTrigger = {
  loadStep: async () => {
    throw new Error("trigger called");
  },
  runRetry: async () => {
    throw new Error("trigger called");
  },
  runEmail: async () => {
    throw new Error("trigger called");
  },
};

const NOW = new Date("2026-10-16T12:00:00.000Z");

function resend(over: { token?: string; now?: Date } = {}) {
  return dispatchManualAction({
    db,
    accountId: ACCOUNT,
    failedPaymentId: FP,
    intent: "resend",
    commit,
    trigger: unusedTrigger,
    resend: resendDepsFor(env),
    now: NOW,
    ...over,
  });
}

beforeEach(() => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  harness.sent = [];
});

function only(): SentMessage {
  expect(harness.sent).toHaveLength(1);
  return harness.sent[0];
}

describe("the manual resend", () => {
  it("one page's press mails once however often it is submitted, and a new page's press mails again", async () => {
    seed();
    const later = new Date(NOW.getTime() + 2000);
    const steps = () =>
      sqlite
        .prepare("select count(*) as n from recovery_steps where step_type = 'email_resend'")
        .get();
    expect(await resend({ token: "1792152000000" })).toMatchObject({ ok: true });
    expect(await resend({ token: "1792152000000", now: later })).toMatchObject({ ok: true });
    expect(harness.sent).toHaveLength(1);
    expect(steps()).toEqual({ n: 1 });
    // A token that is not a page's load time is no token: each submit is its own send, as before.
    await resend({ token: "1792152060000", now: later });
    await resend({ token: "x", now: new Date(later.getTime() + 2000) });
    expect(harness.sent).toHaveLength(3);
  });

  it("resends the newest step's stored copy as it was, with no regeneration", async () => {
    seed();
    await resend();
    const m = only();
    expect(m.subject).toBe(SUBJECT);
    for (const sentence of ["Hi Jane,", "Your last payment of $99.00 did not go through."]) {
      expect(m.text).toContain(sentence);
      expect(m.html).toContain(sentence);
    }
    expect(m.html).toContain('href="https://foxhound.example.com/e/c/stored-click-token"');
  });

  it.each([
    ["help@example.com", "help@example.com"],
    [null, undefined],
  ])(
    "Reply-To is the merchant's reply-to address (%s), none when unset",
    async (replyTo, expected) => {
      seed({ replyTo });
      await resend();
      expect(only().replyTo).toBe(expected);
    },
  );

  it("reads the payment's own connection, not another connection on the same account", async () => {
    seed({ senderName: "Acme" });
    sqlite.prepare("UPDATE stripe_connections SET is_primary = 0 WHERE id = 'c_e9'").run();
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, livemode, is_primary, stripe_access_token, sender_name, reply_to_email, connected_at, created_at) VALUES ('c_e9_primary', ?, 'acct_s_e9b', 0, 1, 'cipher', 'Primary Co', 'primary@example.com', 1000, 1000)",
      )
      .run(ACCOUNT);
    await resend();
    expect(only().from.name).toBe("Acme");
    expect(only().replyTo).toBeUndefined();
  });

  it("refuses an email whose card-update link has expired, counting from its first send", async () => {
    seed();
    expect(await resend()).toMatchObject({ ok: true });
    // The resend's own row is newer, but carries the same link.
    const later = new Date(NOW.getTime() + 29 * 86_400_000);
    expect(await resend({ now: later })).toEqual({ ok: false, reason: "link_expired" });
    expect(harness.sent).toHaveLength(1);
  });

  it("mails nobody while the account is paused", async () => {
    seed();
    sqlite.prepare("UPDATE accounts SET processing_paused = 1").run();
    expect(await resend()).toEqual({ ok: false, reason: "processing_paused" });
    expect(harness.sent).toEqual([]);
  });
});
