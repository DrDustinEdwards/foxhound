import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";

// A Stripe App install is reached with the tokens its OAuth grant gave: an hour-long access token, refreshed with a
// refresh token that every refresh rolls. The pair is stored sealed in one column, and a refresh is written only
// where the row still holds what the caller read.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  // What Stripe answers, per key: a token, or an error.
  answers: {} as Record<string, unknown[]>,
  calls: [] as { key: string; params: Record<string, string> }[],
}));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/stripe/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/stripe/client")>()),
  getKeyStripe: (key: string) => ({
    oauth: {
      token: async (params: Record<string, string>) => {
        harness.calls.push({ key, params });
        const next = harness.answers[key]?.shift();
        if (next instanceof Error) throw next;
        return next;
      },
    },
  }),
}));

const { exchangeAppCode, currentAccessToken, openTokens, refreshPublishableKey, sealTokens } =
  await import("~/lib/stripe-app/tokens.server");
const { stripeForConnection } = await import("~/lib/stripe/connection-client");
const schema = await import("~/db/schema");

const env = {
  ENCRYPTION_KEY: "b".repeat(64),
  ENCRYPTION_KEY_ID: "k1",
  STRIPE_APP_LIVE_SECRET_KEY: "sk_live_pub",
  STRIPE_APP_TEST_SECRET_KEY: "sk_test_mode",
  STRIPE_TEST_SECRET_KEY: "sk_test_pub",
} as unknown as Env;
const NOW = 1_800_000_000_000;
const granted = (over: Record<string, unknown> = {}) => ({
  access_token: "at_1",
  refresh_token: "rt_1",
  stripe_user_id: "acct_m",
  livemode: true,
  ...over,
});

beforeEach(() => {
  harness.answers = {};
  harness.calls = [];
});

describe("exchanging the install code", () => {
  it("takes the answer of the key for the place the code was made: live, test mode or a sandbox", async () => {
    harness.answers["sk_live_pub"] = [granted()];
    expect(await exchangeAppCode(env, "ac_1", NOW)).toEqual({
      stripeUserId: "acct_m",
      livemode: true,
      tokens: { access: "at_1", refresh: "rt_1", expiresAt: NOW + 3_600_000, key: "live" },
    });

    // A merchant's test mode: the publishing account's test-mode key, and the same Stripe account id as live.
    harness.answers["sk_live_pub"] = [new Error("not a live code")];
    harness.answers["sk_test_mode"] = [granted({ livemode: false })];
    const testMode = await exchangeAppCode(env, "ac_t", NOW);
    expect(testMode).toMatchObject({ stripeUserId: "acct_m", livemode: false });
    expect(testMode.tokens.key).toBe("test");

    harness.calls = [];
    harness.answers["sk_live_pub"] = [new Error("not a live code")];
    harness.answers["sk_test_mode"] = [new Error("not a test-mode code")];
    harness.answers["sk_test_pub"] = [granted({ livemode: false, stripe_user_id: "acct_s" })];
    const sandbox = await exchangeAppCode(env, "ac_2", NOW);
    expect(sandbox).toMatchObject({ stripeUserId: "acct_s", livemode: false });
    expect(sandbox.tokens.key).toBe("sandbox");
    expect(harness.calls.map((c) => c.key)).toEqual(["sk_live_pub", "sk_test_mode", "sk_test_pub"]);
  });

  it("refuses a code no key accepts, a grant without its parts, and a mode with no key", async () => {
    harness.answers["sk_live_pub"] = [new Error("x")];
    harness.answers["sk_test_mode"] = [new Error("z")];
    harness.answers["sk_test_pub"] = [new Error("y")];
    await expect(exchangeAppCode(env, "ac_3")).rejects.toThrow("no configured key");

    harness.answers["sk_live_pub"] = [granted({ stripe_user_id: undefined })];
    await expect(exchangeAppCode(env, "ac_4")).rejects.toThrow("stripe_user_id");
    harness.answers["sk_live_pub"] = [granted({ refresh_token: undefined })];
    await expect(exchangeAppCode(env, "ac_5")).rejects.toThrow("missing a token");

    const noKeys = {
      ...env,
      STRIPE_APP_LIVE_SECRET_KEY: undefined,
      STRIPE_APP_TEST_SECRET_KEY: undefined,
      STRIPE_TEST_SECRET_KEY: undefined,
    };
    await expect(exchangeAppCode(noKeys as unknown as Env, "ac_6")).rejects.toThrow(
      "no configured key",
    );
  });

  it("reads a sandbox grant without a livemode flag as a sandbox one", async () => {
    harness.answers["sk_live_pub"] = [granted({ livemode: undefined })];
    expect((await exchangeAppCode(env, "ac_7")).livemode).toBe(false);
  });
});

describe("the install's publishable key", () => {
  it("is taken from the exchange and kept with the sealed tokens", async () => {
    harness.answers["sk_live_pub"] = [granted({ stripe_publishable_key: "pk_live_m" })];
    const grant = await exchangeAppCode(env, "ac_pk", NOW);
    expect(grant.tokens.publishableKey).toBe("pk_live_m");
    expect(await openTokens(env, await sealTokens(env, grant.tokens))).toEqual(grant.tokens);

    // A response without one gives a set without one (sets sealed earlier carry none either).
    harness.answers["sk_live_pub"] = [granted()];
    expect((await exchangeAppCode(env, "ac_nopk", NOW)).tokens).not.toHaveProperty(
      "publishableKey",
    );
  });
});

describe("sealed tokens", () => {
  it("round-trips, and refuses a value that is not a token set", async () => {
    const tokens = { access: "a", refresh: "r", expiresAt: 5 };
    expect(await openTokens(env, await sealTokens(env, tokens))).toEqual(tokens);
    // The key that made a set is kept with it; a word that names no key is dropped.
    const keyed = { ...tokens, key: "test" as const };
    expect(await openTokens(env, await sealTokens(env, keyed))).toEqual(keyed);
    expect(await openTokens(env, await sealTokens(env, { ...tokens, key: "x" as never }))).toEqual(
      tokens,
    );
    const { encryptToken } = await import("~/lib/stripe/encryption");
    await expect(openTokens(env, await encryptToken(env, '{"access":"a"}'))).rejects.toThrow(
      "malformed",
    );
  });
});

describe("the access token to act with", () => {
  async function connect(expiresAt: number) {
    const mem = createInMemoryDb();
    harness.db = mem.db;
    const sealed = await sealTokens(env, { access: "at_old", refresh: "rt_old", expiresAt });
    const at = new Date("2026-12-01T00:00:00.000Z");
    await mem.db.insert(schema.accounts).values({ id: "acc_1", name: "A", createdAt: at });
    await mem.db.insert(schema.stripeConnections).values({
      id: "conn_1",
      accountId: "acc_1",
      stripeUserId: "acct_m",
      kind: "app",
      stripeAccessToken: sealed,
      livemode: true,
      createdAt: at,
    });
    return { mem, sealed };
  }
  const stored = async (mem: ReturnType<typeof createInMemoryDb>) =>
    (
      mem.sqlite.prepare("SELECT stripe_access_token AS t FROM stripe_connections").get() as {
        t: string;
      }
    ).t;

  it("uses a fresh token as it is, and refreshes one about to lapse, keeping the new pair", async () => {
    const fresh = await connect(NOW + 10 * 60_000);
    const cred = { stripeUserId: "acct_m", livemode: true, stripeAccessToken: fresh.sealed };
    expect(await currentAccessToken(env, cred, NOW)).toBe("at_old");
    expect(harness.calls).toEqual([]);

    const lapsing = await connect(NOW + 30_000);
    harness.answers["sk_live_pub"] = [granted({ access_token: "at_new", refresh_token: "rt_new" })];
    const next = await currentAccessToken(
      env,
      { stripeUserId: "acct_m", livemode: true, stripeAccessToken: lapsing.sealed },
      NOW,
    );
    expect(next).toBe("at_new");
    expect(harness.calls[0]).toEqual({
      key: "sk_live_pub",
      params: { grant_type: "refresh_token", refresh_token: "rt_old" },
    });
    expect(await openTokens(env, await stored(lapsing.mem))).toEqual({
      access: "at_new",
      refresh: "rt_new",
      expiresAt: NOW + 3_600_000,
      key: "live",
    });
  });

  it("refreshes with the key that made the tokens: test mode's, or the sandbox's for an older set", async () => {
    const testMode = createInMemoryDb();
    harness.db = testMode.db;
    const at = new Date("2026-12-01T00:00:00.000Z");
    const seal = (key?: "test") =>
      sealTokens(env, { access: "at_old", refresh: "rt_old", expiresAt: NOW - 1, key });
    const sealedTest = await seal("test");
    await testMode.db.insert(schema.accounts).values({ id: "acc_1", name: "A", createdAt: at });
    await testMode.db.insert(schema.stripeConnections).values({
      id: "conn_t",
      accountId: "acc_1",
      stripeUserId: "acct_m",
      kind: "app",
      stripeAccessToken: sealedTest,
      livemode: false,
      createdAt: at,
    });
    const cred = { stripeUserId: "acct_m", livemode: false, stripeAccessToken: sealedTest };
    harness.answers["sk_test_mode"] = [granted({ access_token: "at_t" })];
    expect(await currentAccessToken(env, cred, NOW)).toBe("at_t");
    expect(harness.calls.map((c) => c.key)).toEqual(["sk_test_mode"]);

    // Sealed before the key was recorded: an install that is not live was a sandbox one.
    harness.calls = [];
    const sealedOld = await seal();
    testMode.sqlite.prepare("UPDATE stripe_connections SET stripe_access_token = ?").run(sealedOld);
    harness.answers["sk_test_pub"] = [granted({ access_token: "at_s" })];
    expect(await currentAccessToken(env, { ...cred, stripeAccessToken: sealedOld }, NOW)).toBe(
      "at_s",
    );
    expect(harness.calls.map((c) => c.key)).toEqual(["sk_test_pub"]);
  });

  it("takes the winner's tokens when another call refreshed first, and fails when none did", async () => {
    const { mem, sealed } = await connect(NOW - 1);
    const cred = { stripeUserId: "acct_m", livemode: true, stripeAccessToken: sealed };
    // The other call's refresh already rolled the stored pair; this call's refresh token is dead.
    const winner = await sealTokens(env, {
      access: "at_won",
      refresh: "rt_won",
      expiresAt: NOW + 3_000_000,
    });
    mem.sqlite.prepare("UPDATE stripe_connections SET stripe_access_token = ?").run(winner);
    harness.answers["sk_live_pub"] = [new Error("refresh token already used")];
    expect(await currentAccessToken(env, cred, NOW)).toBe("at_won");

    // Nothing rolled it and the refresh failed: the caller learns it cannot act.
    mem.sqlite.prepare("UPDATE stripe_connections SET stripe_access_token = ?").run(sealed);
    harness.answers["sk_live_pub"] = [new Error("revoked")];
    await expect(currentAccessToken(env, cred, NOW)).rejects.toThrow("refresh failed");

    // A stored pair that is itself expired is no help either.
    mem.sqlite
      .prepare("UPDATE stripe_connections SET stripe_access_token = ?")
      .run(await sealTokens(env, { access: "a", refresh: "r", expiresAt: NOW - 5 }));
    harness.answers["sk_live_pub"] = [new Error("revoked")];
    await expect(currentAccessToken(env, cred, NOW)).rejects.toThrow("refresh failed");

    // A sandbox install with no sandbox key cannot refresh.
    const noKey = { ...env, STRIPE_TEST_SECRET_KEY: undefined } as unknown as Env;
    await expect(currentAccessToken(noKey, { ...cred, livemode: false }, NOW)).rejects.toThrow(
      "refresh failed",
    );

    // A connection that was disconnected has nothing to refresh or read back.
    mem.sqlite.prepare("UPDATE stripe_connections SET disconnected_at = 1").run();
    await expect(currentAccessToken(env, cred, NOW)).rejects.toThrow("refresh failed");
  });

  it("gives a client for an app install by its token, and none once the token is cleared", async () => {
    const { sealed } = await connect(Date.now() + 10 * 60_000);
    const app = {
      kind: "app",
      stripeUserId: "acct_m",
      livemode: true,
      stripeAccessToken: sealed,
    } as const;
    expect(await stripeForConnection(env, app)).not.toBeNull();
    expect(await stripeForConnection(env, { ...app, stripeAccessToken: null })).toBeNull();
    expect(await stripeForConnection(env, null)).toBeNull();
  });
});

describe("the publishable key on a refresh", () => {
  const pkOf = (mem: ReturnType<typeof createInMemoryDb>) =>
    (
      mem.sqlite.prepare("SELECT stripe_publishable_key AS k FROM stripe_connections").get() as {
        k: string | null;
      }
    ).k;

  async function connect(
    tokens: { expiresAt: number; publishableKey?: string },
    column: string | null,
  ) {
    const mem = createInMemoryDb();
    harness.db = mem.db;
    const sealed = await sealTokens(env, { access: "at_old", refresh: "rt_old", ...tokens });
    const at = new Date("2026-12-01T00:00:00.000Z");
    await mem.db.insert(schema.accounts).values({ id: "acc_1", name: "A", createdAt: at });
    await mem.db.insert(schema.stripeConnections).values({
      id: "conn_1",
      accountId: "acc_1",
      stripeUserId: "acct_m",
      kind: "app",
      stripeAccessToken: sealed,
      stripePublishableKey: column,
      livemode: true,
      createdAt: at,
    });
    return { mem, cred: { stripeUserId: "acct_m", livemode: true, stripeAccessToken: sealed } };
  }

  it("is written to the connection with the refreshed tokens, and kept when a refresh sends none", async () => {
    const lapsing = await connect({ expiresAt: NOW - 1 }, null);
    harness.answers["sk_live_pub"] = [
      granted({ access_token: "at_1", stripe_publishable_key: "pk_live_a" }),
    ];
    expect(await currentAccessToken(env, lapsing.cred, NOW)).toBe("at_1");
    expect(pkOf(lapsing.mem)).toBe("pk_live_a");
    const row = lapsing.mem.sqlite
      .prepare("SELECT stripe_access_token AS t FROM stripe_connections")
      .get() as { t: string };
    expect((await openTokens(env, row.t)).publishableKey).toBe("pk_live_a");

    // The next refresh answers without a key: the one known stays, in the column and in the set.
    harness.answers["sk_live_pub"] = [granted({ access_token: "at_2", refresh_token: "rt_2" })];
    expect(
      await currentAccessToken(env, { ...lapsing.cred, stripeAccessToken: row.t }, NOW + 3_700_000),
    ).toBe("at_2");
    expect(pkOf(lapsing.mem)).toBe("pk_live_a");
    const next = lapsing.mem.sqlite
      .prepare("SELECT stripe_access_token AS t FROM stripe_connections")
      .get() as { t: string };
    expect((await openTokens(env, next.t)).publishableKey).toBe("pk_live_a");
  });

  it("is fetched by a forced refresh for an install that has none, token still fresh", async () => {
    const fresh = await connect({ expiresAt: NOW + 10 * 60_000 }, null);
    harness.answers["sk_live_pub"] = [
      granted({ access_token: "at_f", refresh_token: "rt_f", stripe_publishable_key: "pk_live_f" }),
    ];
    expect(await refreshPublishableKey(env, fresh.cred, NOW)).toBe("pk_live_f");
    expect(harness.calls).toEqual([
      { key: "sk_live_pub", params: { grant_type: "refresh_token", refresh_token: "rt_old" } },
    ]);
    expect(pkOf(fresh.mem)).toBe("pk_live_f");
  });

  it("reads what the call that refreshed first wrote, and answers null when Stripe sends no key", async () => {
    const raced = await connect({ expiresAt: NOW + 10 * 60_000 }, null);
    raced.mem.sqlite
      .prepare(
        "UPDATE stripe_connections SET stripe_access_token = 'rolled', stripe_publishable_key = 'pk_live_w'",
      )
      .run();
    harness.answers["sk_live_pub"] = [new Error("refresh token already used")];
    expect(await refreshPublishableKey(env, raced.cred, NOW)).toBe("pk_live_w");

    const keyless = await connect({ expiresAt: NOW + 10 * 60_000 }, null);
    harness.answers["sk_live_pub"] = [granted({ access_token: "at_n" })];
    expect(await refreshPublishableKey(env, keyless.cred, NOW)).toBeNull();
    expect(pkOf(keyless.mem)).toBeNull();
  });
});
