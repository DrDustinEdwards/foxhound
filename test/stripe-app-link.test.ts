import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";

// Linking a Stripe App install: a live install joins the person's active account (owners only), or a new one; a
// sandbox install always gets its own billing-exempt account with customer emails off; a link token is good only
// for its purpose and for 30 minutes.

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/money/execute", () => ({
  executeMoneyWrite: async (_env: Env, write: { build: (db: unknown) => unknown[] }) => {
    await (harness.db as { batch: (s: unknown[]) => Promise<unknown> }).batch(
      write.build(harness.db),
    );
    return { applied: true };
  },
}));
vi.mock("~/lib/stripe/connection-client", () => ({
  stripeForConnection: async () => ({
    accounts: { retrieve: async () => ({ business_profile: { name: "Acme Co" } }) },
  }),
}));

const { linkInstall, linkUrl, planLink, readLinkToken } =
  await import("~/lib/stripe-app/link.server");

const env = { EMAIL_TOKEN_KEY: "a".repeat(64) } as unknown as Env;
const live = { stripeAccountId: "acct_live", livemode: true };
const sandbox = { stripeAccountId: "acct_sandbox", livemode: false };
let sqlite: Database.Database;

beforeEach(() => {
  let db;
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  sqlite.prepare("INSERT INTO accounts (id, name, created_at) VALUES ('a1', 'Mine', 1000)").run();
  sqlite
    .prepare(
      "INSERT INTO account_members (id, account_id, user_id, role, status, created_at) VALUES ('m1', 'a1', 'u_owner', 'owner', 'active', 1000), ('m2', 'a1', 'u_member', 'member', 'active', 1000)",
    )
    .run();
});

describe("the link token", () => {
  it("carries the install, and is refused when stale or tampered", async () => {
    const url = await linkUrl(env, "https://foxhoundapp.com", live);
    expect(url.startsWith("https://foxhoundapp.com/stripe-app/link?t=")).toBe(true);
    const token = decodeURIComponent(url.split("t=")[1]);
    expect(await readLinkToken(env, token)).toEqual(live);
    expect(await readLinkToken(env, token, Date.now() + 31 * 60_000)).toBeNull();
    expect(await readLinkToken(env, `${token}x`)).toBeNull();
    expect(await readLinkToken(env, null)).toBeNull();
  });
});

describe("linking", () => {
  it("joins a live install to the owner's active account", async () => {
    expect(await planLink(env, "u_owner", "a1", live)).toMatchObject({
      kind: "join",
      accountId: "a1",
    });
    expect(await linkInstall(env, "u_owner", "a1", live)).toEqual({ ok: true, accountId: "a1" });
    expect(
      sqlite.prepare("SELECT account_id, kind, livemode FROM stripe_connections").all(),
    ).toEqual([{ account_id: "a1", kind: "app", livemode: 1 }]);
    expect(await planLink(env, "u_owner", "a1", live)).toEqual({ kind: "linked", accountId: "a1" });
  });

  it("refuses a member who is not an owner, and a stranger once the account is linked", async () => {
    expect(await linkInstall(env, "u_member", "a1", live)).toMatchObject({
      ok: false,
      plan: { kind: "not_owner" },
    });
    await linkInstall(env, "u_owner", "a1", live);
    expect(await planLink(env, "u_stranger", null, live)).toEqual({ kind: "held_elsewhere" });
  });

  it("gives a sandbox install its own billing-exempt account with emails off, owned by the person", async () => {
    const result = await linkInstall(env, "u_owner", "a1", sandbox);
    expect(result.ok).toBe(true);
    const accountId = (result as { accountId: string }).accountId;
    expect(accountId).not.toBe("a1");
    expect(
      sqlite
        .prepare("SELECT name, billing_exempt, live_sends_enabled FROM accounts WHERE id = ?")
        .get(accountId),
    ).toEqual({ name: "Acme Co (sandbox)", billing_exempt: 1, live_sends_enabled: 0 });
    expect(
      sqlite
        .prepare("SELECT kind, livemode FROM stripe_connections WHERE account_id = ?")
        .get(accountId),
    ).toEqual({ kind: "app", livemode: 0 });
    expect(
      sqlite
        .prepare("SELECT user_id, role FROM account_members WHERE account_id = ?")
        .get(accountId),
    ).toEqual({ user_id: "u_owner", role: "owner" });
  });

  it("creates a new account for a live install when the person has none", async () => {
    const result = await linkInstall(env, "u_new", null, live);
    expect(result.ok).toBe(true);
    expect(
      sqlite
        .prepare("SELECT name, billing_exempt FROM accounts WHERE id = ?")
        .get((result as { accountId: string }).accountId),
    ).toEqual({ name: "Acme Co", billing_exempt: 0 });
  });
});
