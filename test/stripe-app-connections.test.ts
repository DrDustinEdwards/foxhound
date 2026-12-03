import { describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";

// A Stripe App install has no token: Foxhound's own key in the install's mode reaches it, and its events route by mode.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  accountClients: [] as string[][],
}));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/stripe/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/stripe/client")>()),
  getAccountStripe: (key: string, account: string) => {
    harness.accountClients.push([key, account]);
    return {};
  },
}));

const { stripeForConnection } = await import("~/lib/stripe/connection-client");
const { resolveConnection } = await import("~/lib/webhooks/lookups");
const schema = await import("~/db/schema");

const env = {
  STRIPE_SECRET_KEY: "sk_live_platform",
  STRIPE_APP_LIVE_SECRET_KEY: "sk_live_x",
  STRIPE_TEST_SECRET_KEY: "sk_test_x",
} as unknown as Env;
const app = (livemode: boolean) =>
  ({
    kind: "app",
    stripeUserId: "acct_m",
    stripeAccessToken: null,
    livemode,
  }) as const;

describe("stripeForConnection", () => {
  it("acts on an app install with the publishing account's key of its mode, never the platform key", async () => {
    expect(await stripeForConnection(env, app(true))).not.toBeNull();
    expect(await stripeForConnection(env, app(false))).not.toBeNull();
    expect(harness.accountClients).toEqual([
      ["sk_live_x", "acct_m"],
      ["sk_test_x", "acct_m"],
    ]);
  });

  it("has no client for an OAuth connection whose token was cleared, or an app install with no key for its mode", async () => {
    const oauth = { ...app(true), kind: "oauth" } as const;
    expect(await stripeForConnection(env, oauth)).toBeNull();
    const platformOnly = {
      STRIPE_SECRET_KEY: "sk_live_platform",
    } as unknown as Env;
    expect(await stripeForConnection(platformOnly, app(false))).toBeNull();
    expect(await stripeForConnection(platformOnly, app(true))).toBeNull();
  });
});

describe("resolveConnection routes by the event's mode", () => {
  it("sends a test-mode event to the sandbox install and a live one to the live connection", async () => {
    const { db } = createInMemoryDb();
    harness.db = db;
    const at = new Date("2026-11-30T00:00:00.000Z");
    await db.insert(schema.accounts).values([
      { id: "acc_live", name: "Live", createdAt: at },
      {
        id: "acc_sandbox",
        name: "Sandbox",
        createdAt: at,
        billingExempt: true,
      },
    ]);
    await db.insert(schema.stripeConnections).values([
      {
        id: "conn_live",
        accountId: "acc_live",
        stripeUserId: "acct_m",
        createdAt: at,
      },
      {
        id: "conn_sandbox",
        accountId: "acc_sandbox",
        stripeUserId: "acct_s",
        kind: "app",
        livemode: false,
        createdAt: at,
      },
    ]);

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
    const { db } = createInMemoryDb();
    harness.db = db;
    const at = new Date("2026-11-30T00:00:00.000Z");
    await db.insert(schema.accounts).values([
      { id: "acc_live", name: "Live", createdAt: at, liveSendsEnabled: true },
      {
        id: "acc_sandbox",
        name: "Sandbox",
        createdAt: at,
        liveSendsEnabled: true,
      },
      { id: "acc_both", name: "Both", createdAt: at, liveSendsEnabled: true },
    ]);
    await db.insert(schema.stripeConnections).values([
      {
        id: "conn_live",
        accountId: "acc_live",
        stripeUserId: "acct_m",
        createdAt: at,
      },
      {
        id: "conn_sandbox",
        accountId: "acc_sandbox",
        stripeUserId: "acct_s",
        kind: "app",
        livemode: false,
        createdAt: at,
      },
      {
        id: "conn_both_live",
        accountId: "acc_both",
        stripeUserId: "acct_b",
        createdAt: at,
      },
      {
        id: "conn_both_sandbox",
        accountId: "acc_both",
        stripeUserId: "acct_b_sandbox",
        kind: "app",
        livemode: false,
        createdAt: at,
      },
    ]);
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
      ({
        liveSendsEnabled: true,
        connection: { ...app(livemode) },
      }) as unknown as Parameters<typeof toEmailContext>[0];
    expect(toEmailContext(row(true)).liveSendsEnabled).toBe(true);
    expect(toEmailContext(row(false)).liveSendsEnabled).toBe(false);
  });
});
