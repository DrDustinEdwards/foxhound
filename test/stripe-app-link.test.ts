import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";

// Linking a Stripe App install: /stripe-app/installed only records a claim, and only the app's signed confirm
// attaches it. A live install joins the person's active account (owners only); a sandbox install gets its own
// billing-exempt account with customer emails off; a claim is good for 30 minutes.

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

const link = await import("~/lib/stripe-app/link.server");
const {
  claimCodeFor,
  CLAIM_CODE_MAX_ATTEMPTS,
  deleteStaleClaims,
  owningCaller,
  pendingClaim,
  planLink,
  requestLink,
} = link;
const CONFIRMER = { stripeUserId: "usr_1", accountName: "Acme Co" };
/** The code of the install's claim as the database holds it, at any age. */
const codeOf = (install: { stripeAccountId: string; livemode: boolean }) =>
  (
    sqlite
      .prepare("SELECT code FROM stripe_app_link_claims WHERE stripe_user_id = ? AND livemode = ?")
      .get(install.stripeAccountId, install.livemode ? 1 : 0) as { code: string } | undefined
  )?.code ?? "";
/** The app's confirm, by a Stripe user who typed the claim's code. */
const confirmLink = (e: Env, install: typeof live, who: typeof CONFIRMER, now?: Date) =>
  link.confirmLink(e, install, { ...who, code: codeOf(install) }, now);

const env = {} as unknown as Env;
const SEALED = "sealed-tokens";
const live = { stripeAccountId: "acct_live", livemode: true };
const sandbox = { stripeAccountId: "acct_sandbox", livemode: false };
let sqlite: Database.Database;

/** The whole link: the person approves the install, then the app confirms. */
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
          "SELECT account_id, kind, livemode, stripe_access_token AS token, stripe_publishable_key AS pk FROM stripe_connections",
        )
        .all(),
    ).toEqual([
      { account_id: "a1", kind: "app", livemode: 1, token: SEALED, pk: "pk_live_install" },
    ]);
    expect(await pendingClaim(env, live)).toBeNull();
    expect(await confirmLink(env, live, CONFIRMER)).toBeNull();
    expect(await planLink(env, "u_owner", "a1", live)).toEqual({
      kind: "linked",
      accountId: "a1",
      connectionId: expect.any(String),
    });
  });

  it("replaces an earlier claim, and lets a claim go stale after 30 minutes", async () => {
    sqlite
      .prepare("INSERT INTO accounts (id, name, created_at) VALUES ('a2', 'Other', 1000)")
      .run();
    sqlite
      .prepare(
        "INSERT INTO account_members (id, account_id, user_id, role, status, created_at) VALUES ('m3', 'a2', 'u_stranger', 'owner', 'active', 1000)",
      )
      .run();
    await requestLink(env, "u_stranger", "a2", live, SEALED);
    await requestLink(env, "u_owner", "a1", live, SEALED);
    expect(await pendingClaim(env, live)).toMatchObject({
      email: "owner@example.com",
    });
    expect(await pendingClaim(env, live, Date.now() + 31 * 60_000)).toBeNull();
    expect(await confirmLink(env, live, CONFIRMER, new Date(Date.now() + 31 * 60_000))).toBeNull();
  });

  it("deletes stale claims in the sweep, and when another install's claim is written", async () => {
    const tokens = () =>
      sqlite.prepare("SELECT stripe_user_id AS u FROM stripe_app_link_claims ORDER BY u").all();
    const age = (stripeUserId: string) =>
      sqlite
        .prepare("UPDATE stripe_app_link_claims SET created_at = ? WHERE stripe_user_id = ?")
        .run(Date.now() - 31 * 60_000, stripeUserId);
    await requestLink(env, "u_owner", "a1", live, SEALED);
    await requestLink(env, "u_owner", "a1", sandbox, SEALED);
    age("acct_live");
    expect(await deleteStaleClaims(env)).toBe(1);
    expect(tokens()).toEqual([{ u: "acct_sandbox" }]);

    age("acct_sandbox");
    await requestLink(env, "u_owner", "a1", live, SEALED);
    expect(tokens()).toEqual([{ u: "acct_live" }]);
  });

  it("is no claim once the session that asked has signed out or expired", async () => {
    sqlite
      .prepare(
        "INSERT INTO session (id, expires_at, token, updated_at, user_id, active_account_id) VALUES ('s_asked', ?, 't1', 1000, 'u_owner', 'a1')",
      )
      .run(Date.now() + 60 * 60_000);
    await requestLink(env, "u_owner", "a1", live, SEALED, "s_asked");
    expect(await pendingClaim(env, live)).not.toBeNull();

    sqlite.prepare("UPDATE session SET expires_at = ?").run(Date.now() - 1);
    expect(await pendingClaim(env, live)).toBeNull();
    sqlite.prepare("DELETE FROM session").run();
    expect(await pendingClaim(env, live)).toBeNull();
    expect(await confirmLink(env, live, CONFIRMER)).toBeNull();
    expect(sqlite.prepare("SELECT count(*) AS n FROM stripe_connections").get()).toEqual({ n: 0 });
  });

  it("records no claim for a live install by a member who is not an owner, or by a person with no account", async () => {
    expect(await requestLink(env, "u_member", "a1", live, SEALED)).toEqual({
      kind: "not_owner",
      accountName: "Mine",
    });
    expect(await requestLink(env, "u_new", null, live, SEALED)).toEqual({
      kind: "not_owner",
      accountName: null,
    });
    expect(await pendingClaim(env, live)).toBeNull();
    expect(sqlite.prepare("SELECT count(*) AS n FROM accounts").get()).toEqual({ n: 1 });
  });

  it("refuses at the confirm an owner who lost the account after asking, and keeps the claim", async () => {
    await requestLink(env, "u_owner", "a1", live, SEALED);
    sqlite.prepare("UPDATE account_members SET role = 'member' WHERE id = 'm1'").run();
    expect(await confirmLink(env, live, CONFIRMER)).toEqual({
      ok: false,
      plan: { kind: "not_owner", accountName: "Mine" },
    });
    expect(sqlite.prepare("SELECT count(*) AS n FROM stripe_connections").get()).toEqual({ n: 0 });
    expect(await pendingClaim(env, live)).not.toBeNull();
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
    // A refused link records no Stripe user as its sign-in.
    expect(sqlite.prepare("SELECT count(*) AS n FROM stripe_app_users").get()).toEqual({ n: 0 });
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

describe("the claim's code", () => {
  const wrongFor = (code: string) => (code === "000000" ? "000001" : "000000");

  it("is six digits, shown only to the sign-in session that asked", async () => {
    sqlite
      .prepare(
        "INSERT INTO session (id, expires_at, token, updated_at, user_id) VALUES ('s_asked', 9e12, 't1', 1000, 'u_owner'), ('s_other', 9e12, 't2', 1000, 'u_owner')",
      )
      .run();
    await requestLink(env, "u_owner", "a1", live, SEALED, "s_asked");
    const code = codeOf(live);
    expect(code).toMatch(/^\d{6}$/);
    expect(await claimCodeFor(env, live, { userId: "u_owner", sessionId: "s_asked" })).toBe(code);
    expect(await claimCodeFor(env, live, { userId: "u_owner", sessionId: "s_other" })).toBeNull();
    expect(await claimCodeFor(env, live, { userId: "u_member", sessionId: "s_asked" })).toBeNull();
    expect(
      await claimCodeFor(env, sandbox, { userId: "u_owner", sessionId: "s_asked" }),
    ).toBeNull();
    // Asking again makes a new claim with its own count of tries.
    await link.confirmLink(env, live, { ...CONFIRMER, code: wrongFor(code) });
    await requestLink(env, "u_owner", "a1", live, SEALED, "s_asked");
    expect(sqlite.prepare("SELECT code_attempts AS n FROM stripe_app_link_claims").get()).toEqual({
      n: 0,
    });
  });

  it("attaches nothing on a wrong code, and deletes the claim after five tries", async () => {
    await requestLink(env, "u_owner", "a1", live, SEALED);
    const code = codeOf(live);
    for (let left = CLAIM_CODE_MAX_ATTEMPTS - 1; left >= 0; left -= 1) {
      expect(
        await link.confirmLink(env, live, { ...CONFIRMER, code: wrongFor(code) }),
        `${left} left`,
      ).toEqual({ ok: false, wrongCode: true, left });
    }
    expect(sqlite.prepare("SELECT count(*) AS n FROM stripe_app_link_claims").get()).toEqual({
      n: 0,
    });
    // The right code is no use once the claim is gone.
    expect(await link.confirmLink(env, live, { ...CONFIRMER, code })).toBeNull();
    expect(sqlite.prepare("SELECT count(*) AS n FROM stripe_connections").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT count(*) AS n FROM stripe_app_users").get()).toEqual({ n: 0 });
  });

  it("takes the right code after wrong ones, and counts guesses sent at once", async () => {
    await requestLink(env, "u_owner", "a1", live, SEALED);
    const code = codeOf(live);
    const guesses = await Promise.all(
      Array.from({ length: CLAIM_CODE_MAX_ATTEMPTS - 1 }, () =>
        link.confirmLink(env, live, { ...CONFIRMER, code: wrongFor(code) }),
      ),
    );
    expect(guesses.map((g) => (g && "left" in g ? g.left : null)).sort()).toEqual([1, 2, 3, 4]);
    expect(await link.confirmLink(env, live, { ...CONFIRMER, code })).toEqual({
      ok: true,
      accountId: "a1",
    });
  });

  it("never confirms a claim made before codes, whatever is sent", async () => {
    await requestLink(env, "u_owner", "a1", live, SEALED);
    sqlite.prepare("UPDATE stripe_app_link_claims SET code = NULL").run();
    expect(await link.confirmLink(env, live, { ...CONFIRMER, code: "" })).toMatchObject({
      wrongCode: true,
    });
  });
});

describe("linking", () => {
  it("reports a linked account to a stranger as held elsewhere", async () => {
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

  it("never joins a live install to a test account, and never a test install to a live one", async () => {
    const test = (await linkInstall("u_owner", "a1", sandbox)) as { accountId: string };
    // The session now sits on the test account, and the person presses Connect Stripe for live mode.
    expect(await requestLink(env, "u_owner", test.accountId, live, SEALED)).toEqual({
      kind: "test_account",
    });
    expect(await pendingClaim(env, live)).toBeNull();
    // Still a test account once its test install is gone.
    sqlite.prepare("UPDATE stripe_connections SET disconnected_at = 2000").run();
    expect(await planLink(env, "u_owner", test.accountId, live)).toEqual({ kind: "test_account" });

    // A claim made on a live account is refused at the confirm when the account has become a test one.
    await requestLink(env, "u_owner", "a1", live, SEALED);
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, is_primary, connected_at, created_at) VALUES ('c_t', 'a1', 'acct_t', 'app', 0, 1, 1000, 1000)",
      )
      .run();
    expect(await confirmLink(env, live, CONFIRMER)).toEqual({
      ok: false,
      plan: { kind: "test_account" },
    });
    sqlite.prepare("DELETE FROM stripe_connections WHERE id = 'c_t'").run();

    // A test install from a live account gets an account of its own, whatever account is active.
    expect(
      await planLink(env, "u_owner", "a1", { ...sandbox, stripeAccountId: "acct_s2" }),
    ).toEqual({ kind: "create" });
  });

  it("joins a live install to a billing-exempt account whose connections are all live", async () => {
    sqlite.prepare("UPDATE accounts SET billing_exempt = 1 WHERE id = 'a1'").run();
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, is_primary, connected_at, created_at) VALUES ('c_legacy', 'a1', 'acct_legacy', 'oauth', 1, 1, 1000, 1000)",
      )
      .run();
    expect(await linkInstall("u_owner", "a1", live)).toEqual({ ok: true, accountId: "a1" });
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
});
