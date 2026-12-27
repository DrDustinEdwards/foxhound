import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { merchantContext } from "./helpers/merchant-context";

// /setup reads the account a part per request, and its button saves every box and turns recovery on, or does nothing.

const harness = vi.hoisted(() => ({ db: null as unknown, history: [] as string[], audits: 0 }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/webhooks/missed-events.server", () => ({
  readHistory: async () => harness.history.shift(),
}));

const dashboard = await import("~/routes/app/dashboard");
const { action, loader } = await import("~/routes/app/setup");

let sqlite: Database.Database;
beforeEach(() => {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  sqlite.exec(
    "INSERT INTO accounts (id, name, created_at, live_sends_enabled, winback_notifications_enabled) VALUES ('acct_1', 'Acme', 1, 0, 0); INSERT INTO stripe_connections (id, account_id, stripe_user_id, stripe_access_token, is_primary, livemode, connected_at, created_at) VALUES ('c', 'acct_1', 'acct_stripe', 'enc', 1, 1, 1000, 1)",
  );
});

const context = () => merchantContext({ accountId: "acct_1" });
async function post(fields: Record<string, string>) {
  const body = new URLSearchParams(fields);
  return action({
    request: new Request("https://foxhoundapp.test/setup", { method: "POST", body }),
    context: context(),
    params: {},
  } as never);
}
const saved = () =>
  sqlite
    .prepare(
      "SELECT live_sends_enabled AS isOn, recovery_started_at AS startedAt, winback_notifications_enabled AS winback, notification_email AS alerts, sender_name AS sender, reply_to_email AS replyTo FROM accounts JOIN stripe_connections ON account_id = accounts.id",
    )
    .get() as Record<string, unknown>;

const BOXES = {
  intent: "start",
  senderName: "Acme Billing",
  replyToEmail: "help@acme.test",
  notificationEmail: "owner@acme.test",
};

describe("Start recovering", () => {
  it("saves every box, turns recovery on, keeps a switch turned off, and offers the passkey", async () => {
    const thrown = await post(BOXES).catch((r: Response) => r);
    expect((thrown as Response).headers.get("location")).toBe("/passkey?next=/setup");
    expect(saved()).toMatchObject({
      isOn: 1,
      winback: 0,
      alerts: "owner@acme.test",
      sender: "Acme Billing",
      replyTo: "help@acme.test",
    });
    expect(saved().startedAt).not.toBeNull();
  });

  it.each([
    ["replyToEmail", "not an address"],
    ["notificationEmail", "nope"],
    ["senderName", "x".repeat(500)],
  ])("starts nothing and marks the box when %s is refused", async (field, value) => {
    const refused = (await post({ ...BOXES, [field]: value })) as { data: unknown };
    expect(refused.data).toMatchObject({ error: expect.any(String), field });
    expect(saved()).toMatchObject({ isOn: 0, startedAt: null, sender: null, replyTo: null });
  });

  it("is refused on a test account", async () => {
    sqlite.exec("UPDATE stripe_connections SET livemode = 0");
    expect(((await post(BOXES)) as { data: unknown }).data).toHaveProperty("error");
    expect(saved().isOn).toBe(0);
  });
});

describe("the page", () => {
  const state = async () =>
    (
      (await loader({
        request: new Request("https://foxhoundapp.test/setup"),
        context: context(),
        params: {},
      } as never)) as { state: string }
    ).state;

  it("knows a new account from one that turned recovery off, one with it on, and a test account", async () => {
    expect(await state()).toBe("new");
    sqlite.exec("UPDATE accounts SET recovery_started_at = 1");
    expect(await state()).toBe("off");
    sqlite.exec("UPDATE accounts SET live_sends_enabled = 1");
    expect(await state()).toBe("on");
    sqlite.exec("UPDATE stripe_connections SET livemode = 0");
    expect(await state()).toBe("test");
  });

  it("says when the next email and card retry run, once recovery is on", async () => {
    sqlite.exec(
      `UPDATE accounts SET live_sends_enabled = 1;
       INSERT INTO failed_payments (id, account_id, stripe_event_id, stripe_invoice_id, stripe_customer_id, customer_email, amount_cents, currency, decline_category, status, detected_at) VALUES ('p', 'acct_1', 'evt', 'in', 'cus', 'c@example.com', 4900, 'usd', 'soft', 'active', 1), ('q', 'acct_1', 'evt2', 'in2', 'cus', 'c@example.com', 4900, 'usd', 'soft', 'recovered', 1);
       INSERT INTO recovery_steps (id, failed_payment_id, account_id, step_type, step_number, scheduled_at) VALUES ('1', 'p', 'acct_1', 'email_day3', 2, 9000), ('2', 'p', 'acct_1', 'email_day1', 1, 5000), ('3', 'p', 'acct_1', 'retry_early', 1, 7000), ('4', 'q', 'acct_1', 'email_day1', 1, 100)`,
    );
    const page = (await loader({
      request: new Request("https://foxhoundapp.test/setup"),
      context: context(),
      params: {},
    } as never)) as { next: unknown };
    expect(page.next).toMatchObject({
      count: 1,
      totals: [{ currency: "usd", cents: 4900 }],
      emailAt: new Date(5000),
      retryAt: new Date(7000),
    });
  });

  it("leaves the console without recovery figures until recovery has been on", async () => {
    const consolePage = async () =>
      (await dashboard.loader({
        request: new Request("https://foxhoundapp.test/setup"),
        context: context(),
        params: {},
      } as never)) as {
        neverOn: boolean;
        recoveryOff: boolean;
      };
    expect(await consolePage()).toMatchObject({ neverOn: true, recoveryOff: true });
    sqlite.exec("UPDATE accounts SET recovery_started_at = 1");
    expect(await consolePage()).toMatchObject({ neverOn: false, recoveryOff: true });
  });

  it("asks again while history is unread, and says so when Stripe cannot be read", async () => {
    harness.history = ["more", "failed"];
    const read = async () => ((await post({ intent: "read" })) as { data: unknown }).data;
    expect(await read()).toEqual({ read: { done: false } });
    expect(await read()).toMatchObject({ read: { done: false, failed: expect.any(String) } });
  });
});
