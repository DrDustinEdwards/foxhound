import { base64url, sha256 } from "@dustinedwards/site-runtime/encoding";
import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection } from "./helpers/seed";

// Linking a Stripe App install: /stripe-app/installed only records a claim, and only the app's signed confirm
// attaches it. A live install joins the person's active account (owners only); a sandbox install gets its own
// billing-exempt account with customer emails off; a claim is good for 30 minutes.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  // The keys the money Durable Object has stored for good: a key it has seen is a replay, applied false.
  keys: new Set<string>(),
}));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/money/execute", async () => ({
  executeMoneyWrite: (await import("./helpers/inmemory-db")).moneyWriteOn(
    () => harness.db,
    () => harness.keys,
  ),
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
const { owningCaller, planLink, requestLink, requestOwnerClaim } = link;
const { CLAIM_CODE_MAX_ATTEMPTS, deleteStaleClaims, issueClaimCode, pendingClaim } =
  await import("~/lib/stripe-app/claims.server");
const CONFIRMER = { stripeUserId: "usr_1", accountName: "Acme Co" };
/** The app's PKCE pair, as createOAuthState makes one. */
const VERIFIER = "v".repeat(43);
const CHALLENGE = base64url(await sha256(VERIFIER));
/** The person who asked approves at /stripe-app/authorize; answers the code it sends back to the app. */
const approve = async (
  install: { stripeAccountId: string; livemode: boolean },
  userId = "u_owner",
) => (await issueClaimCode(env, install, userId, CHALLENGE)) ?? "";
/** The app's confirm, by a Stripe user who came back from approving as the claim's own sign-in. */
const confirmLink = async (e: Env, install: typeof live, who: typeof CONFIRMER, now?: Date) => {
  const claim = await pendingClaim(e, install, now?.getTime());
  const code = claim ? await approve(install, claim.userId) : "";
  return link.confirmLink(e, install, { ...who, proof: { code, verifier: VERIFIER } }, now);
};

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

/** A live session for this person; answers its id. */
const signedIn = (userId: string) => {
  const id = crypto.randomUUID();
  sqlite
    .prepare(
      "INSERT INTO session (id, user_id, token, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)",
    )
    .run(id, userId, id, Date.now() + 3_600_000);
  return id;
};

beforeEach(() => {
  let db;
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  harness.keys.clear();
  sqlite
    .prepare(
      "INSERT INTO user (id, name, email) VALUES ('u_owner', 'O', 'owner@example.com'), ('u_member', 'M', 'member@example.com'), ('u_new', 'N', 'new@example.com'), ('u_stranger', 'S', 'stranger@example.com')",
    )
    .run();
  addAccount(sqlite, { id: "a1", name: "Mine" });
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
    addAccount(sqlite, { id: "a2" });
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

  it("does not join an owner's other account when the one they asked for is gone from their list", async () => {
    addAccount(sqlite, { id: "a0", name: "Earlier" });
    sqlite
      .prepare(
        "INSERT INTO account_members (id, account_id, user_id, role, status, created_at) VALUES ('m0', 'a0', 'u_owner', 'owner', 'active', 500)",
      )
      .run();
    await requestLink(env, "u_owner", "a1", live, SEALED);
    sqlite.prepare("DELETE FROM account_members WHERE id = 'm1'").run();
    expect(await confirmLink(env, live, CONFIRMER)).toMatchObject({
      ok: false,
      plan: { kind: "join", accountId: "a0" },
    });
    expect(sqlite.prepare("SELECT count(*) AS n FROM stripe_connections").get()).toEqual({ n: 0 });
  });

  it("reports another account's live attachment as held elsewhere, and keeps the claim to retry", async () => {
    await requestLink(env, "u_owner", "a1", live, SEALED);
    // Another account attaches the Stripe account after the claim was made.
    addAccount(sqlite, { id: "a2" });
    addConnection(sqlite, {
      id: "c_other",
      accountId: "a2",
      stripeUserId: "acct_live",
      kind: "app",
    });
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
  const confirmWith = (proof: { code: string; verifier: string }) =>
    link.confirmLink(env, live, { ...CONFIRMER, proof });

  it("is given only to the sign-in that asked, and only once it approves", async () => {
    await requestLink(env, "u_owner", "a1", live, SEALED);
    expect(await issueClaimCode(env, live, "u_member", CHALLENGE)).toBeNull();
    expect(await issueClaimCode(env, sandbox, "u_owner", CHALLENGE)).toBeNull();
    // Not yet approved: nothing confirms.
    expect(await confirmWith({ code: "", verifier: VERIFIER })).toMatchObject({ wrongCode: true });
    const code = await approve(live);
    expect(code.length).toBeGreaterThanOrEqual(43);
    // Only its hash is kept.
    const row = sqlite.prepare("SELECT code, code_challenge FROM stripe_app_link_claims").get();
    expect(row).toEqual({ code: expect.not.stringContaining(code), code_challenge: CHALLENGE });
    expect(await confirmWith({ code, verifier: VERIFIER })).toEqual({ ok: true, accountId: "a1" });
  });

  it("needs the verifier behind the challenge, so a code read on its way back is no use alone", async () => {
    await requestLink(env, "u_owner", "a1", live, SEALED);
    const code = await approve(live);
    expect(await confirmWith({ code, verifier: "w".repeat(43) })).toMatchObject({
      wrongCode: true,
    });
    expect(await confirmWith({ code, verifier: "short" })).toMatchObject({ wrongCode: true });
    expect(sqlite.prepare("SELECT count(*) AS n FROM stripe_connections").get()).toEqual({ n: 0 });
  });

  it("attaches nothing on a wrong code, and deletes the claim after five tries", async () => {
    await requestLink(env, "u_owner", "a1", live, SEALED);
    const code = await approve(live);
    for (let left = CLAIM_CODE_MAX_ATTEMPTS - 1; left >= 0; left -= 1) {
      expect(await confirmWith({ code: "wrong", verifier: VERIFIER }), `${left} left`).toEqual({
        ok: false,
        wrongCode: true,
        left,
      });
    }
    expect(sqlite.prepare("SELECT count(*) AS n FROM stripe_app_link_claims").get()).toEqual({
      n: 0,
    });
    // The right code is no use once the claim is gone.
    expect(await confirmWith({ code, verifier: VERIFIER })).toBeNull();
    expect(sqlite.prepare("SELECT count(*) AS n FROM stripe_connections").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT count(*) AS n FROM stripe_app_users").get()).toEqual({ n: 0 });
  });

  it("counts guesses sent at once, and a new approval starts a new count with a new code", async () => {
    await requestLink(env, "u_owner", "a1", live, SEALED);
    const first = await approve(live);
    const guesses = await Promise.all(
      Array.from({ length: CLAIM_CODE_MAX_ATTEMPTS - 1 }, () =>
        confirmWith({ code: "wrong", verifier: VERIFIER }),
      ),
    );
    expect(guesses.map((g) => (g && "left" in g ? g.left : null)).sort()).toEqual([1, 2, 3, 4]);
    const second = await approve(live);
    expect(sqlite.prepare("SELECT code_attempts AS n FROM stripe_app_link_claims").get()).toEqual({
      n: 0,
    });
    expect(await confirmWith({ code: first, verifier: VERIFIER })).toMatchObject({
      wrongCode: true,
    });
    expect(await confirmWith({ code: second, verifier: VERIFIER })).toEqual({
      ok: true,
      accountId: "a1",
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
    addConnection(sqlite, {
      id: "c_t",
      accountId: "a1",
      stripeUserId: "acct_t",
      kind: "app",
      livemode: false,
    });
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
    addConnection(sqlite, { id: "c_legacy", accountId: "a1", stripeUserId: "acct_legacy" });
    // One live Stripe account at a time: the other one is disconnected first.
    expect(await planLink(env, "u_owner", "a1", live)).toEqual({ kind: "has_stripe" });
    sqlite.prepare("UPDATE stripe_connections SET disconnected_at = 2000").run();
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

  it("is recorded for an owner of a linked install, and for no one else", async () => {
    const asks = (userId: string) =>
      requestOwnerClaim(env, live, { userId, sessionId: signedIn(userId) });
    // Not linked yet: there is nothing to own.
    expect(await asks("u_owner")).toBe(false);
    await linkInstall("u_owner", "a1", live);
    sqlite.prepare("DELETE FROM stripe_app_users").run();
    expect(await asks("u_member")).toBe(false);
    expect(await asks("u_stranger")).toBe(false);
    expect(await pendingClaim(env, live)).toBeNull();

    expect(await asks("u_owner")).toBe(true);
    expect(await confirmLink(env, live, CONFIRMER)).toEqual({ ok: true, accountId: "a1" });
    expect(await owningCaller(env, "a1", caller)).toMatchObject({ userId: "u_owner" });
    expect(sqlite.prepare("SELECT count(*) AS n FROM stripe_connections").get()).toEqual({ n: 1 });
  });

  it("learns a nameless connection's business name, and keeps one it has", async () => {
    const name = () => sqlite.prepare("SELECT name FROM stripe_connections").pluck().get();
    const confirmed = async () => {
      await requestOwnerClaim(env, live, { userId: "u_owner", sessionId: signedIn("u_owner") });
      await confirmLink(env, live, CONFIRMER);
      return name();
    };
    await linkInstall("u_owner", "a1", live);
    sqlite.exec("UPDATE stripe_connections SET name = NULL");
    expect(await confirmed()).toBe(CONFIRMER.accountName);
    sqlite.exec("UPDATE stripe_connections SET name = 'Kept'");
    expect(await confirmed()).toBe("Kept");
  });

  it("attaches nothing when the install was disconnected before the owner confirmed", async () => {
    await linkInstall("u_owner", "a1", live);
    await requestOwnerClaim(env, live, { userId: "u_owner", sessionId: signedIn("u_owner") });
    sqlite.prepare("UPDATE stripe_connections SET disconnected_at = 2000").run();
    expect(await confirmLink(env, live, CONFIRMER)).toMatchObject({ ok: false });
    expect(
      sqlite
        .prepare("SELECT count(*) AS n FROM stripe_connections WHERE disconnected_at IS NULL")
        .get(),
    ).toEqual({ n: 0 });
  });
});
