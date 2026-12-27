import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";

// The emailed link's landing: /connect with no live Stripe connection, /setup until recovery has been on.

const harness = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/auth")>()),
  getBetterAuth: async () => ({
    api: {
      getSession: async () => ({ user: { id: "user_1" }, session: { activeAccountId: null } }),
      listPasskeys: async () => [],
    },
  }),
}));

// The offer itself is asked for (site-runtime's shouldOfferPasskey); this test is where it goes on to.
vi.mock("@dustinedwards/site-runtime/sign-in", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dustinedwards/site-runtime/sign-in")>()),
  shouldOfferPasskey: async () => true,
}));

const { loader } = await import("~/routes/auth/passkey-offer");

let sqlite: Database.Database;

beforeEach(() => {
  let db: unknown;
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  sqlite
    .prepare(
      "INSERT INTO user (id, name, email, email_verified, updated_at) VALUES ('user_1', '', 'owner@acme.test', 1, 0)",
    )
    .run();
  sqlite
    .prepare("INSERT INTO accounts (id, name, created_at) VALUES ('acct_1', 'Acme', 1000)")
    .run();
  sqlite
    .prepare(
      "INSERT INTO account_members (id, account_id, user_id, role, status, created_at) VALUES ('m_1', 'acct_1', 'user_1', 'owner', 'active', 1000)",
    )
    .run();
});

/** Where the landing goes: past the passkey offer, or through it (`offered`) once recovery has been on. */
async function landing(
  next: string,
): Promise<{ next: string; offered: boolean; recoveryOn?: boolean }> {
  const ctx = { get: () => ({ env: {} as Env, ctx: {} as ExecutionContext }) };
  try {
    const shown = (await loader({
      request: new Request(`https://foxhoundapp.test/passkey?next=${encodeURIComponent(next)}`),
      context: ctx,
      params: {},
    } as never)) as { next: string; recoveryOn: boolean };
    return { ...shown, offered: true };
  } catch (thrown) {
    return { next: (thrown as Response).headers.get("location") ?? "", offered: false };
  }
}

const connect = (disconnectedAt: number | null) =>
  sqlite
    .prepare(
      "INSERT INTO stripe_connections (id, account_id, stripe_user_id, stripe_access_token, livemode, connected_at, disconnected_at, created_at) VALUES ('c_1', 'acct_1', 'acct_stripe_1', 'enc', 1, 1000, ?, 1000)",
    )
    .run(disconnectedAt);

describe("the emailed sign-in link's landing", () => {
  it("goes to /connect, then /setup until recovery has been on, then /console with the passkey offer", async () => {
    expect(await landing("/console")).toEqual({ next: "/connect", offered: false });
    connect(null);
    sqlite.prepare("UPDATE accounts SET live_sends_enabled = 0").run();
    expect(await landing("/console")).toEqual({ next: "/setup", offered: false });
    sqlite.prepare("UPDATE accounts SET live_sends_enabled = 1, recovery_started_at = 2000").run();
    expect(await landing("/console")).toMatchObject({ next: "/console", offered: true });
  });

  it("says recovery is on only on the way back from turning it on", async () => {
    connect(null);
    const turn = (on: 0 | 1) =>
      sqlite
        .prepare("UPDATE accounts SET live_sends_enabled = ?, recovery_started_at = 2000")
        .run(on);
    turn(1);
    expect((await landing("/setup")).recoveryOn).toBe(true);
    expect((await landing("/console")).recoveryOn).toBe(false);
    turn(0);
    expect((await landing("/setup")).recoveryOn).toBe(false);
  });

  it("keeps an explicit next", async () => {
    expect((await landing("/invite/tok_1")).next).toBe("/invite/tok_1");
  });

  it("sends an account whose only connection was disconnected back to /connect", async () => {
    connect(2000);
    expect((await landing("/console")).next).toBe("/connect");
  });
});
