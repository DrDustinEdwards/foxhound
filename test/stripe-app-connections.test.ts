import { describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection } from "./helpers/seed";

// A connection with no token cannot be reached, and a Stripe App install's events route by mode.

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
const { stripeForConnection } = await import("~/lib/stripe/connection-client");
const { resolveConnection } = await import("~/lib/webhooks/lookups");

const env = {
  STRIPE_SECRET_KEY: "sk_live_platform",
  STRIPE_APP_LIVE_SECRET_KEY: "sk_live_x",
  STRIPE_TEST_SECRET_KEY: "sk_test_x",
} as unknown as Env;
const app = (livemode: boolean) =>
  ({ kind: "app", stripeUserId: "acct_m", stripeAccessToken: null, livemode }) as const;

/** A live connection (acct_m) for one account, and a sandbox install (acct_s) for another. */
function seed() {
  const { sqlite, db } = createInMemoryDb();
  harness.db = db;
  addAccount(sqlite, { id: "acc_live", liveSendsEnabled: true });
  addAccount(sqlite, { id: "acc_sandbox", liveSendsEnabled: true, billingExempt: true });
  addConnection(sqlite, { id: "conn_live", accountId: "acc_live", stripeUserId: "acct_m" });
  addConnection(sqlite, {
    id: "conn_sandbox",
    accountId: "acc_sandbox",
    stripeUserId: "acct_s",
    kind: "app",
    livemode: false,
  });
  return sqlite;
}

describe("stripeForConnection", () => {
  it("has no client for a connection whose token was cleared, whichever way it was attached", async () => {
    expect(await stripeForConnection(env, { ...app(true), kind: "oauth" })).toBeNull();
    expect(await stripeForConnection(env, app(true))).toBeNull();
    expect(await stripeForConnection(env, app(false))).toBeNull();
  });
});

describe("resolveConnection routes by the event's mode", () => {
  it("sends a test-mode event to the sandbox install and a live one to the live connection", async () => {
    seed();

    expect(await resolveConnection(env, "acct_m", true)).toEqual({
      accountId: "acc_live",
      connectionId: "conn_live",
    });
    expect(await resolveConnection(env, "acct_m", false)).toBeNull();
    expect(await resolveConnection(env, "acct_s", false)).toEqual({
      accountId: "acc_sandbox",
      connectionId: "conn_sandbox",
    });
    expect(await resolveConnection(env, "acct_s", true)).toBeNull();
  });
});

describe("a sandbox install never mails anyone, whatever the account's switch says", () => {
  it("SendGates refuses live sends for a sandbox-only account, but not for one that also has a live connection", async () => {
    const { SendGates } = await import("~/lib/email/dispatch");
    const sqlite = seed();
    addAccount(sqlite, { id: "acc_both", liveSendsEnabled: true });
    addConnection(sqlite, { id: "conn_both", accountId: "acc_both", stripeUserId: "acct_b" });
    addConnection(sqlite, {
      id: "conn_both_sandbox",
      accountId: "acc_both",
      stripeUserId: "acct_b_sandbox",
      kind: "app",
      livemode: false,
      isPrimary: false,
    });
    const both = { to: "c@example.com", accountId: "acc_both" };
    const live = { to: "a@example.com", accountId: "acc_live" };
    const sandbox = { to: "b@example.com", accountId: "acc_sandbox" };
    const gates = await SendGates.read(env, [live, sandbox, both]);
    expect(gates.liveSends(both)).toBe(true);
    expect(gates.liveSends(live)).toBe(true);
    expect(gates.liveSends(sandbox)).toBe(false);
  });

  it("a due recovery email on a test-mode connection is sent as sends-off", async () => {
    const { toEmailContext } = await import("~/lib/cron/due-steps");
    const row = (livemode: boolean) =>
      ({ liveSendsEnabled: true, connection: { ...app(livemode) } }) as unknown as Parameters<
        typeof toEmailContext
      >[0];
    expect(toEmailContext(row(true)).liveSendsEnabled).toBe(true);
    expect(toEmailContext(row(false)).liveSendsEnabled).toBe(false);
  });
});
