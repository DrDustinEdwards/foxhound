import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";

// A merchant hears once after connecting Stripe, then twice more while recovery has never been on, and never again.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  history: [] as string[],
  sent: [] as { to: string; subject: string; text: string }[],
}));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/webhooks/missed-events.server", () => ({
  readHistory: async () => harness.history.shift() ?? "failed",
}));

const { runSetupNotices } = await import("~/lib/cron/setup-notices");

const env = {
  BETTER_AUTH_URL: "https://foxhoundapp.test",
  EMAIL: {
    send: async (m: { to: string; subject: string; text: string }) => {
      harness.sent.push(m);
      return { id: `msg_${harness.sent.length}` };
    },
  },
} as unknown as Env;

const CONNECTED = new Date("2026-11-10T12:00:00Z").getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let sqlite: Database.Database;
beforeEach(() => {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  harness.sent = [];
  harness.history = [];
  seed("acme");
});

function seed(
  id: string,
  o: { email?: string | null; livemode?: 0 | 1; historyRead?: boolean; on?: boolean } = {},
) {
  sqlite
    .prepare(
      "INSERT INTO accounts (id, name, created_at, notification_email, live_sends_enabled) VALUES (?, ?, 1, ?, ?)",
    )
    .run(id, id, o.email === undefined ? `${id}@example.test` : o.email, o.on ? 1 : 0);
  sqlite
    .prepare(
      "INSERT INTO stripe_connections (id, account_id, stripe_user_id, stripe_access_token, livemode, connected_at, history_read_at, created_at) VALUES (?, ?, ?, 'enc', ?, ?, ?, 1)",
    )
    .run(
      `c_${id}`,
      id,
      `acct_${id}`,
      o.livemode ?? 1,
      CONNECTED,
      o.historyRead === false ? null : CONNECTED,
    );
}

/** Every six hours of the 60 days after connecting. */
async function runFor60Days() {
  for (let at = CONNECTED; at < CONNECTED + 60 * DAY; at += 6 * HOUR) {
    await runSetupNotices(env, new Date(at));
  }
}

describe("the merchant's setup mail", () => {
  it("says what was found, reminds twice while recovery has never been on, then stops", async () => {
    sqlite
      .prepare(
        "INSERT INTO failed_payments (id, account_id, stripe_connection_id, stripe_event_id, stripe_invoice_id, stripe_customer_id, customer_email, amount_cents, currency, decline_category, status, detected_at) VALUES ('p1', 'acme', 'c_acme', 'evt_1', 'in_1', 'cus_1', 'c@example.com', 4900, 'usd', 'soft', 'active', ?)",
      )
      .run(CONNECTED);
    await runFor60Days();
    expect(harness.sent.map((m) => m.subject)).toEqual([
      "Your Stripe account is connected",
      "Recovery is still off",
      "Recovery is still off",
    ]);
    expect(harness.sent[0]!.text).toContain("1 failed payment worth $49.00");
    expect(harness.sent[0]!.text).toContain("Recovery is off.");
    expect(harness.sent[1]!.text).not.toContain("last reminder");
    expect(harness.sent[2]!.text).toContain("This is the last reminder.");
    expect(harness.sent[2]!.text).toContain("https://foxhoundapp.test/setup");
  });

  it("sends no reminder once recovery has been on, even if it is off again", async () => {
    sqlite.prepare("UPDATE accounts SET recovery_started_at = ?").run(CONNECTED);
    await runFor60Days();
    expect(harness.sent).toHaveLength(1);
  });

  it("tells an account with recovery on that it is on", async () => {
    sqlite.prepare("DELETE FROM stripe_connections").run();
    seed("busy", { on: true });
    await runFor60Days();
    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0]!.text).toContain("Recovery is on.");
  });

  it("sends nothing to a test account, one with no alert email, or one Stripe will not let it read", async () => {
    sqlite.prepare("DELETE FROM stripe_connections").run();
    seed("test", { livemode: 0 });
    seed("silent", { email: null });
    seed("unread", { historyRead: false });
    await runFor60Days();
    expect(harness.sent).toEqual([]);
  });

  it("reads the history of an account whose owner never opened /setup, and mails once it is in", async () => {
    sqlite.prepare("UPDATE stripe_connections SET history_read_at = NULL").run();
    harness.history = ["more", "done"];
    const at = new Date(CONNECTED + 2 * HOUR);
    await runSetupNotices(env, at);
    expect(harness.sent).toEqual([]);
    await runSetupNotices(env, at);
    expect(harness.sent).toHaveLength(1);
  });

  it("reads a few accounts' history a run, so many new accounts never overrun one", async () => {
    sqlite.prepare("UPDATE stripe_connections SET history_read_at = NULL").run();
    for (let n = 0; n < 6; n++) seed(`more_${n}`, { historyRead: false });
    harness.history = Array.from({ length: 7 }, () => "done");
    await runSetupNotices(env, new Date(CONNECTED + 2 * HOUR));
    expect(harness.history).toHaveLength(2);
    expect(harness.sent).toHaveLength(5);
  });

  it("sends nothing to an account that connected before these mails existed", async () => {
    for (let d = 8; d < 60; d++) await runSetupNotices(env, new Date(CONNECTED + d * DAY));
    expect(harness.sent).toEqual([]);
  });
});
