import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { addAccount, addConnection, addFailedPayment } from "./helpers/seed";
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
  o: { email?: string | null; livemode?: boolean; historyRead?: boolean; on?: boolean } = {},
) {
  addAccount(sqlite, {
    id,
    notificationEmail: o.email === undefined ? `${id}@example.test` : o.email,
    liveSendsEnabled: o.on ?? false,
  });
  addConnection(sqlite, {
    id: `c_${id}`,
    accountId: id,
    livemode: o.livemode ?? true,
    connectedAt: new Date(CONNECTED),
    historyReadAt: o.historyRead === false ? null : new Date(CONNECTED),
  });
}

/** Every six hours of the 60 days after connecting. */
async function runFor60Days() {
  for (let at = CONNECTED; at < CONNECTED + 60 * DAY; at += 6 * HOUR) {
    await runSetupNotices(env, new Date(at));
  }
}

describe("the merchant's setup mail", () => {
  it("says what was found, reminds twice while recovery has never been on, then stops", async () => {
    addFailedPayment(sqlite, {
      id: "p1",
      accountId: "acme",
      stripeConnectionId: "c_acme",
      amountCents: 4900,
      detectedAt: new Date(CONNECTED),
    });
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
    seed("test", { livemode: false });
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
