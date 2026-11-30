import { describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";

// A Stripe App install has no token: Foxhound's own key in the install's mode reaches it, and its events route by mode.

const harness = vi.hoisted(() => ({ db: null as unknown, accountClients: [] as string[][] }));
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
  STRIPE_SECRET_KEY: "sk_live_x",
  STRIPE_TEST_SECRET_KEY: "sk_test_x",
} as unknown as Env;
const app = (livemode: boolean) =>
  ({ kind: "app", stripeUserId: "acct_m", stripeAccessToken: null, livemode }) as const;

describe("stripeForConnection", () => {
  it("acts on an app install with the key of its mode, through the Stripe-Account header", async () => {
    expect(await stripeForConnection(env, app(true))).not.toBeNull();
    expect(await stripeForConnection(env, app(false))).not.toBeNull();
    expect(harness.accountClients).toEqual([
      ["sk_live_x", "acct_m"],
      ["sk_test_x", "acct_m"],
    ]);
  });

  it("has no client for an OAuth connection whose token was cleared, or a sandbox install with no test key", async () => {
    const oauth = { ...app(true), kind: "oauth" } as const;
    expect(await stripeForConnection(env, oauth)).toBeNull();
    expect(
      await stripeForConnection({ STRIPE_SECRET_KEY: "sk_live_x" } as unknown as Env, app(false)),
    ).toBeNull();
  });
});

describe("resolveConnection routes by the event's mode", () => {
  it("sends a test-mode event to the sandbox install and a live one to the live connection", async () => {
    const { db } = createInMemoryDb();
    harness.db = db;
    const at = new Date("2026-11-30T00:00:00.000Z");
    await db.insert(schema.accounts).values([
      { id: "acc_live", name: "Live", createdAt: at },
      { id: "acc_sandbox", name: "Sandbox", createdAt: at, billingExempt: true },
    ]);
    await db.insert(schema.stripeConnections).values([
      { id: "conn_live", accountId: "acc_live", stripeUserId: "acct_m", createdAt: at },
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
