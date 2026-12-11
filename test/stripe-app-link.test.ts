import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";

// Linking a Stripe App install: the link page only records a claim, and only the app's signed confirm attaches it.
// A live install joins the person's active account (owners only), or a new one; a sandbox install always gets its
// own billing-exempt account with customer emails off; a link token and a claim are good for 30 minutes.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  applied: true,
  // The keys the money Durable Object has stored for good: a key it has seen is a replay, applied false.
  keys: new Set<string>(),
}));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/money/execute", () => ({
  executeMoneyWrite: async (
    _env: Env,
    write: { idempotencyKey: string; build: (db: unknown) => unknown[] },
  ) => {
    if (!harness.applied || harness.keys.has(write.idempotencyKey)) return { applied: false };
    harness.keys.add(write.idempotencyKey);
    await (harness.db as { batch: (s: unknown[]) => Promise<unknown> }).batch(
      write.build(harness.db),
    );
    return { applied: true };
  },
}));
vi.mock("~/lib/stripe-app/tokens.server", () => ({
  openTokens: async () => ({
    access: "at",
    refresh: "rt",
    expiresAt: 0,
    publishableKey: "pk_live_install",
  }),
}));

const CONFIRMER = { stripeUserId: "usr_1", accountName: "Acme Co" };
const { confirmLink, owningCaller, pendingClaim, planLink, requestLink } =
  await import("~/lib/stripe-app/link.server");

const env = {} as unknown as Env;
const SEALED = "sealed-tokens";
const live = { stripeAccountId: "acct_live", livemode: true };
const sandbox = { stripeAccountId: "acct_sandbox", livemode: false };
let sqlite: Database.Database;

/** The whole link: the person asks on the page, then the app confirms. */
async function linkInstall(
  userId: string,
  active: string | null,
  install: typeof live,
  sessionId: string | null = null,
) {
  await requestLink(env, userId, active, install, SEALED, sessionId);
  return confirmLink(env, install, CONFIRMER);
}

beforeEach(() => {
  let db;
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  harness.applied = true;
  harness.keys.clear();
  sqlite
    .prepare(
      "INSERT INTO user (id, name, email) VALUES ('u_owner', 'O', 'owner@example.com'), ('u_member', 'M', 'member@example.com'), ('u_new', 'N', 'new@example.com'), ('u_stranger', 'S', 'stranger@example.com')",
    )
    .run();
  sqlite.prepare("INSERT INTO accounts (id, name, created_at) VALUES ('a1', 'Mine', 1000)").run();
  sqlite
    .prepare(
      "INSERT INTO account_members (id, account_id, user_id, role, status, created_at) VALUES ('m1', 'a1', 'u_owner', 'owner', 'active', 1000), ('m2', 'a1', 'u_member', 'member', 'active', 1000)",
    )
    .run();
});

describe("the claim", () => {
  it("attaches nothing until the app confirms, and shows the app whose sign-in asked", async () => {
    expect(await requestLink(env, "u_owner", "a1", live, SEALED)).toMatchObject({
      kind: "join",
    });
    expect(sqlite.prepare("SELECT count(*) AS n FROM stripe_connections").get()).toEqual({ n: 0 });
    expect(await pendingClaim(env, live)).toMatchObject({
      email: "owner@example.com",
    });
    expect(await confirmLink(env, live, CONFIRMER)).toEqual({ ok: true, accountId: "a1" });
    // The connection carries the install's sealed tokens, moved from the claim.
    expect(
      sqlite
        .prepare(
          "SELECT kind, stripe_access_token AS token, stripe_publishable_key AS pk FROM stripe_connections",
        )
        .get(),
    ).toEqual({ kind: "app", token: SEALED, pk: "pk_live_install" });
    expect(await pendingClaim(env, live)).toBeNull();
    expect(await confirmLink(env, live, CONFIRMER)).toBeNull();
  });

  it("replaces an earlier claim, and lets a claim go stale after 30 minutes", async () => {
    await requestLink(env, "u_stranger", null, live, SEALED);
    await requestLink(env, "u_owner", "a1", live, SEALED);
    expect(await pendingClaim(env, live)).toMatchObject({
      email: "owner@example.com",
    });
    expect(await pendingClaim(env, live, Date.now() + 31 * 60_000)).toBeNull();
    expect(await confirmLink(env, live, CONFIRMER, new Date(Date.now() + 31 * 60_000))).toBeNull();
  });

  it("records no claim the person could not act on", async () => {
    expect(await requestLink(env, "u_member", "a1", live, SEALED)).toMatchObject({
      kind: "not_owner",
    });
    expect(await pendingClaim(env, live)).toBeNull();
  });

  it("reports another account's live attachment as held elsewhere, and keeps the claim to retry", async () => {
    await requestLink(env, "u_owner", "a1", live, SEALED);
    // Another account attaches the Stripe account after the claim was made.
    sqlite
      .prepare("INSERT INTO accounts (id, name, created_at) VALUES ('a2', 'Other', 1000)")
      .run();
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, is_primary, connected_at, created_at) VALUES ('c_other', 'a2', 'acct_live', 'app', 1, 1, 1000, 1000)",
      )
      .run();
    expect(await confirmLink(env, live, CONFIRMER)).toEqual({
      ok: false,
      plan: { kind: "held_elsewhere" },
    });
    expect(await pendingClaim(env, live)).not.toBeNull();
  });

  it("joins again after a disconnect: the second claim is a new write, not a replay of the first", async () => {
    expect(await linkInstall("u_owner", "a1", live)).toEqual({ ok: true, accountId: "a1" });
    sqlite.prepare("UPDATE stripe_connections SET disconnected_at = 2000").run();
    expect(await linkInstall("u_owner", "a1", live)).toEqual({ ok: true, accountId: "a1" });
    expect(
      sqlite
        .prepare("SELECT count(*) AS n FROM stripe_connections WHERE disconnected_at IS NULL")
        .get(),
    ).toEqual({ n: 1 });
  });
});

describe("linking", () => {
  it("joins a live install to the owner's active account", async () => {
    expect(await planLink(env, "u_owner", "a1", live)).toMatchObject({
      kind: "join",
      accountId: "a1",
    });
    expect(await linkInstall("u_owner", "a1", live)).toEqual({
      ok: true,
      accountId: "a1",
    });
    expect(
      sqlite.prepare("SELECT account_id, kind, livemode FROM stripe_connections").all(),
    ).toEqual([{ account_id: "a1", kind: "app", livemode: 1 }]);
    expect(await planLink(env, "u_owner", "a1", live)).toEqual({
      kind: "linked",
      accountId: "a1",
    });
  });

  it("refuses a member who is not an owner, and a stranger once the account is linked", async () => {
    expect(await linkInstall("u_member", "a1", live)).toBeNull();
    await linkInstall("u_owner", "a1", live);
    expect(await planLink(env, "u_stranger", null, live)).toEqual({
      kind: "held_elsewhere",
    });
  });

  it("gives a sandbox install its own billing-exempt account with emails off, owned by the person", async () => {
    const result = await linkInstall("u_owner", "a1", sandbox);
    expect(result?.ok).toBe(true);
    const accountId = (result as { accountId: string }).accountId;
    expect(accountId).not.toBe("a1");
    expect(
      sqlite
        .prepare("SELECT name, billing_exempt, live_sends_enabled FROM accounts WHERE id = ?")
        .get(accountId),
    ).toEqual({
      name: "Acme Co (test)",
      billing_exempt: 1,
      live_sends_enabled: 0,
    });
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

  it("moves the session that asked to the linked account, and no other session", async () => {
    sqlite
      .prepare(
        "INSERT INTO session (id, expires_at, token, updated_at, user_id, active_account_id) VALUES ('s_asked', 9e12, 't1', 1000, 'u_owner', 'a1'), ('s_phone', 9e12, 't2', 1000, 'u_owner', 'a1'), ('s_member', 9e12, 't3', 1000, 'u_member', 'a1')",
      )
      .run();
    const { accountId } = (await linkInstall("u_owner", "a1", sandbox, "s_asked")) as {
      accountId: string;
    };
    expect(
      sqlite.prepare("SELECT id, active_account_id AS active FROM session ORDER BY id").all(),
    ).toEqual([
      { id: "s_asked", active: accountId },
      { id: "s_member", active: "a1" },
      { id: "s_phone", active: "a1" },
    ]);
  });

  it("brings a reinstalled test install back to the test account it left, and never to another person's", async () => {
    const first = (await linkInstall("u_owner", "a1", sandbox)) as { accountId: string };
    sqlite.prepare("UPDATE stripe_connections SET disconnected_at = 2000").run();
    expect(await linkInstall("u_owner", "a1", sandbox)).toEqual({
      ok: true,
      accountId: first.accountId,
    });
    expect(sqlite.prepare("SELECT count(*) AS n FROM accounts").get()).toEqual({ n: 2 });
    // The connection it left is taken up again, so what was recorded against it reaches Stripe through the new install.
    expect(
      sqlite
        .prepare("SELECT count(*) AS n, max(disconnected_at) AS left FROM stripe_connections")
        .get(),
    ).toEqual({ n: 1, left: null });

    sqlite.prepare("UPDATE stripe_connections SET disconnected_at = 3000").run();
    const other = (await linkInstall("u_new", null, sandbox)) as { accountId: string };
    expect(other.accountId).not.toBe(first.accountId);
  });

  it("creates a new account for a live install when the person has none", async () => {
    const result = await linkInstall("u_new", null, live);
    expect(result?.ok).toBe(true);
    expect(
      sqlite
        .prepare("SELECT name, billing_exempt FROM accounts WHERE id = ?")
        .get((result as { accountId: string }).accountId),
    ).toEqual({ name: "Acme Co", billing_exempt: 0 });
  });
});

describe("the Stripe user who confirmed", () => {
  const caller = { ...live, stripeUserId: "usr_1" };

  it("is the claim's sign-in, and may act as owner only while that sign-in owns the account", async () => {
    expect(await owningCaller(env, "a1", caller)).toBeNull();
    await linkInstall("u_owner", "a1", live);
    expect(await owningCaller(env, "a1", caller)).toEqual({
      userId: "u_owner",
      email: "owner@example.com",
    });
    // Another Stripe user on the same account, or the same user in the other mode, is no one Foxhound knows.
    expect(await owningCaller(env, "a1", { ...caller, stripeUserId: "usr_2" })).toBeNull();
    expect(await owningCaller(env, "a1", { ...caller, livemode: false })).toBeNull();
    sqlite.prepare("UPDATE account_members SET role = 'member' WHERE id = 'm1'").run();
    expect(await owningCaller(env, "a1", caller)).toBeNull();
  });

  it("is not recorded when the link is refused", async () => {
    await requestLink(env, "u_owner", "a1", live, SEALED);
    // Another account attaches the Stripe account after the claim was made.
    sqlite
      .prepare("INSERT INTO accounts (id, name, created_at) VALUES ('a2', 'Other', 1000)")
      .run();
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, is_primary, connected_at, created_at) VALUES ('c_other', 'a2', 'acct_live', 'app', 1, 1, 1000, 1000)",
      )
      .run();
    await confirmLink(env, live, CONFIRMER);
    expect(sqlite.prepare("SELECT count(*) AS n FROM stripe_app_users").get()).toEqual({ n: 0 });
  });
});
