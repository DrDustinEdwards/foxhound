import type Database from "better-sqlite3";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import { createInMemoryDb, inMemoryMoneyWriter } from "./helpers/inmemory-db";

// /stripe-app/installed finishes an install only for the signed-in owner who started it, in the browser that started
// it: it exchanges the code for the install's tokens and records the ask to link, and attaches nothing.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  session: null as unknown,
  grant: null as unknown,
  exchanges: [] as string[],
  failExchange: false,
}));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/auth/session", () => ({ getSession: async () => harness.session }));
vi.mock("~/lib/stripe-app/tokens.server", () => ({
  exchangeAppCode: async (_env: unknown, code: string) => {
    harness.exchanges.push(code);
    if (harness.failExchange) throw new Error("code refused");
    return harness.grant;
  },
  sealTokens: async () => "sealed-new",
  openTokens: async () => ({ access: "at", refresh: "rt", expiresAt: 1 }),
}));

const { loader } = await import("~/routes/stripe-app/installed");
const authorize = await import("~/routes/stripe-app/authorize");
const { requestLink } = await import("~/lib/stripe-app/link.server");
const { buildConnectState, AUDIT_ACTION, CONNECT_ACTION } =
  await import("~/lib/stripe/connect-state");
const { STRIPE_OAUTH_STATE_COOKIE } = await import("~/lib/stripe/constants");

let sqlite: Database.Database;

function signIn(userId: string, activeAccountId: string | null) {
  harness.session = {
    user: { id: userId, name: userId, email: `${userId}@test.test` },
    session: { id: `s_${userId}`, activeAccountId },
  };
}

beforeEach(() => {
  let db;
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  harness.session = null;
  harness.exchanges = [];
  harness.failExchange = false;
  harness.grant = {
    stripeUserId: "acct_x",
    livemode: true,
    tokens: { access: "at", refresh: "rt", expiresAt: 1 },
  };
  sqlite
    .prepare(
      "INSERT INTO user (id, name, email, email_verified, updated_at) VALUES ('u_owner','O','o@t.test',0,0), ('u_member','M','m@t.test',0,0), ('u_none','N','n@t.test',0,0)",
    )
    .run();
  sqlite.prepare("INSERT INTO accounts (id, name, created_at) VALUES ('a1','Acme',1000)").run();
  sqlite
    .prepare(
      "INSERT INTO account_members (id, account_id, user_id, role, status, created_at) VALUES ('m1','a1','u_owner','owner','active',1000), ('m2','a1','u_member','member','active',1000)",
    )
    .run();
});

const context = {
  get(key: unknown) {
    if (key === cloudflareContext) return { env: {} as Env, ctx: {} };
    throw new Error("unexpected context key");
  },
} as unknown as Parameters<typeof loader>[0]["context"];

async function installed(
  opts: {
    action?: string;
    state?: string | null;
    cookie?: string;
    code?: string | null;
    error?: string;
    /** More of the browser's cookies, as a Cookie header's text. */
    jar?: string;
  } = {},
): Promise<Response> {
  const uid = (harness.session as { user: { id: string } } | null)?.user.id ?? null;
  const minted = buildConnectState((opts.action ?? CONNECT_ACTION) as never, uid);
  const url = new URL("https://foxhoundapp.test/stripe-app/installed");
  if (opts.code !== null) url.searchParams.set("code", opts.code ?? "ac_1");
  if (opts.state !== null) url.searchParams.set("state", opts.state ?? minted);
  if (opts.error) url.searchParams.set("error", opts.error);
  const jar = [`${STRIPE_OAUTH_STATE_COOKIE}=${encodeURIComponent(opts.cookie ?? minted)}`];
  if (opts.jar) jar.push(opts.jar);
  const headers = new Headers({ cookie: jar.join("; ") });
  try {
    return (await loader({
      context,
      request: new Request(url, { headers }),
      params: {},
    } as never)) as unknown as Response;
  } catch (thrown) {
    return thrown as Response;
  }
}

const where = (r: Response) => r.headers.get("location");
const claims = () =>
  sqlite
    .prepare(
      "SELECT stripe_user_id AS u, stripe_token AS t, user_id AS p FROM stripe_app_link_claims",
    )
    .all();

/** The held-install cookie a response set, as a Cookie header's text, or null when it set none or cleared it. */
const heldCookie = (res: Response) => {
  const set = res.headers.getSetCookie().find((c) => c.startsWith("__Host-fh_held_install="));
  const pair = set?.split(";")[0] ?? "";
  return pair.endsWith("=") || !pair ? null : pair;
};
const held = () =>
  sqlite
    .prepare(
      "SELECT stripe_user_id AS u, livemode AS l, stripe_token AS t FROM stripe_app_held_installs",
    )
    .all();
const SIGN_IN_TO_TAKE = `/login?next=${encodeURIComponent("/stripe-app/installed")}`;

describe("finishing a Stripe App install", () => {
  it("records the owner's ask with the install's sealed tokens, and attaches nothing", async () => {
    signIn("u_owner", "a1");
    const res = await installed();
    expect(where(res)).toBe("/connect?installed=1&stripe=acct_x");
    expect(harness.exchanges).toEqual(["ac_1"]);
    expect(claims()).toEqual([{ u: "acct_x", t: "sealed-new", p: "u_owner" }]);
    expect(sqlite.prepare("SELECT count(*) AS n FROM stripe_connections").get()).toEqual({ n: 0 });
  });

  it("exchanges nothing for a state that is not this person's, this browser's, or the connect flow's", async () => {
    signIn("u_owner", "a1");
    for (const res of [
      await installed({ cookie: "forged" }),
      await installed({ action: AUDIT_ACTION }),
      await installed({ state: "{}" }),
    ]) {
      expect(where(res)).toBe("/connect?error=invalid_state");
    }
    // Started by one person, finished by another in the same browser.
    const started = buildConnectState(CONNECT_ACTION, "u_owner");
    signIn("u_member", "a1");
    expect(where(await installed({ state: started, cookie: started }))).toBe(
      "/connect?error=invalid_state",
    );
    expect(harness.exchanges).toEqual([]);
    expect(claims()).toEqual([]);
  });

  it("sends Stripe's refusal, a missing code and a member's live install back to /connect, and holds a live install while a person with no account names one", async () => {
    signIn("u_owner", "a1");
    expect(where(await installed({ error: "access_denied" }))).toBe("/connect?error=denied");
    expect(where(await installed({ code: null }))).toBe("/connect?error=no_code");
    signIn("u_member", "a1");
    expect(where(await installed())).toBe("/connect?error=owner_required");
    signIn("u_none", null);
    expect(where(await installed())).toBe("/connect");
    expect(held()).toHaveLength(1);
    expect(claims()).toEqual([]);
  });

  it("reports a code Stripe refused, and another account's install, without recording a claim", async () => {
    signIn("u_owner", "a1");
    harness.failExchange = true;
    expect(where(await installed())).toBe("/connect?error=token_exchange_failed");
    harness.failExchange = false;

    sqlite.prepare("INSERT INTO accounts (id, name, created_at) VALUES ('a2','Other',1000)").run();
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, is_primary, connected_at, created_at, stripe_access_token) VALUES ('c2','a2','acct_x','app',1,1,1000,1000,'old')",
      )
      .run();
    expect(where(await installed())).toBe("/connect?error=stripe_account_already_connected");
    expect(claims()).toEqual([]);
  });

  const token = () =>
    (
      sqlite.prepare("SELECT stripe_access_token AS t FROM stripe_connections").get() as {
        t: string;
      }
    ).t;

  it("leaves a Connect connection's token alone when the same Stripe account approves the app", async () => {
    signIn("u_owner", "a1");
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, is_primary, connected_at, created_at, stripe_access_token) VALUES ('c1','a1','acct_x','oauth',1,1,1000,1000,'connect-token')",
      )
      .run();
    expect(where(await installed())).toBe("/connect?error=already_connected");
    expect(token()).toBe("connect-token");
    expect(claims()).toEqual([]);
  });

  it("renews nothing for a member of the account that holds the connection, owner of another or not", async () => {
    sqlite.prepare("INSERT INTO accounts (id, name, created_at) VALUES ('a2','Own',1000)").run();
    sqlite
      .prepare(
        "INSERT INTO account_members (id, account_id, user_id, role, status, created_at) VALUES ('m3','a2','u_member','owner','active',1000)",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, is_primary, connected_at, created_at, stripe_access_token) VALUES ('c1','a1','acct_x','app',1,1,1000,1000,'old')",
      )
      .run();
    // Owner of the active account, only a member of the one that holds the Stripe account.
    signIn("u_member", "a2");
    expect(where(await installed())).toBe("/connect?error=owner_required");
    expect(token()).toBe("old");
  });

  it("sends a live install started from a test account back to /connect, with no claim", async () => {
    signIn("u_owner", "a1");
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, is_primary, connected_at, created_at, stripe_access_token) VALUES ('c_test','a1','acct_t','app',0,1,1000,1000,'old')",
      )
      .run();
    expect(where(await installed())).toBe("/connect?error=test_account");
    expect(claims()).toEqual([]);
  });

  it("renews the tokens of an account already linked to this one, with the grant's publishable key when it has one", async () => {
    signIn("u_owner", "a1");
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, is_primary, connected_at, created_at, stripe_access_token, stripe_publishable_key) VALUES ('c1','a1','acct_x','app',1,1,1000,1000,'old','pk_live_old')",
      )
      .run();
    const key = () =>
      (
        sqlite.prepare("SELECT stripe_publishable_key AS k FROM stripe_connections").get() as {
          k: string;
        }
      ).k;

    expect(where(await installed())).toBe("/console");
    expect(token()).toBe("sealed-new");
    expect(claims()).toEqual([]);
    // A grant without a publishable key leaves the known one.
    expect(key()).toBe("pk_live_old");

    harness.grant = {
      stripeUserId: "acct_x",
      livemode: true,
      tokens: { access: "at", refresh: "rt", expiresAt: 1, publishableKey: "pk_live_new" },
    };
    expect(where(await installed())).toBe("/console");
    expect(key()).toBe("pk_live_new");
  });
});

describe("an install that did not start on /connect (a code with no state)", () => {
  it("is exchanged at once and held for the signed-out browser, and becomes the ask of whoever signs in there", async () => {
    const res = await installed({ state: null });
    expect(where(res)).toBe(SIGN_IN_TO_TAKE);
    expect(harness.exchanges).toEqual(["ac_1"]);
    expect(held()).toEqual([{ u: "acct_x", l: 1, t: "sealed-new" }]);
    expect(claims()).toEqual([]);
    const jar = heldCookie(res)!;
    expect(res.headers.getSetCookie().join("\n")).toMatch(
      /__Host-fh_held_install=[^;]+;.*HttpOnly/,
    );

    // Another browser, signed in, takes nothing: it holds no cookie, or a made-up one.
    signIn("u_member", "a1");
    expect(where(await installed({ code: null }))).toBe("/connect?error=no_code");
    expect(where(await installed({ code: null, jar: "__Host-fh_held_install=guess" }))).toBe(
      "/connect?error=install_expired",
    );
    expect(held()).toHaveLength(1);

    // The person who signs in in that browser comes back here and the install becomes their ask, once.
    signIn("u_owner", "a1");
    const taken = await installed({ code: null, jar });
    expect(where(taken)).toBe("/connect?installed=1&stripe=acct_x");
    expect(heldCookie(taken)).toBeNull();
    expect(claims()).toEqual([{ u: "acct_x", t: "sealed-new", p: "u_owner" }]);
    expect(held()).toEqual([]);
    expect(where(await installed({ code: null, jar }))).toBe("/connect?error=install_expired");
  });

  it("is no one's after 30 minutes", async () => {
    const res = await installed({ state: null });
    sqlite.prepare("UPDATE stripe_app_held_installs SET created_at = created_at - 1800000").run();
    signIn("u_owner", "a1");
    expect(where(await installed({ code: null, jar: heldCookie(res)! }))).toBe(
      "/connect?error=install_expired",
    );
    expect(claims()).toEqual([]);
  });

  it("becomes the signed-in person's ask straight away, a test install even with no account", async () => {
    signIn("u_owner", "a1");
    expect(where(await installed({ state: null }))).toBe("/connect?installed=1&stripe=acct_x");
    expect(claims()).toEqual([{ u: "acct_x", t: "sealed-new", p: "u_owner" }]);

    sqlite.prepare("DELETE FROM stripe_app_link_claims").run();
    harness.grant = {
      stripeUserId: "acct_t",
      livemode: false,
      tokens: { access: "a", refresh: "r", expiresAt: 1 },
    };
    signIn("u_none", null);
    expect(where(await installed({ state: null }))).toBe(
      "/connect?installed=1&stripe=acct_t&test=1",
    );
    expect(claims()).toEqual([{ u: "acct_t", t: "sealed-new", p: "u_none" }]);
  });

  it("waits while a person with no account names one, then becomes their ask", async () => {
    signIn("u_none", null);
    const res = await installed({ state: null });
    expect(where(res)).toBe("/connect");
    expect(held()).toHaveLength(1);
    const { action: connectAction } = await import("~/routes/auth/connect");
    const env = { MONEY_WRITER: inMemoryMoneyWriter(() => sqlite).binding } as unknown as Env;
    const named = (await connectAction({
      context: { get: () => ({ env, ctx: {} }) },
      request: new Request("https://foxhoundapp.test/connect", {
        method: "POST",
        headers: { cookie: heldCookie(res)! },
        body: new URLSearchParams({ name: "New Co" }),
      }),
      params: {},
    } as never)) as Response;
    expect(named.headers.get("location")).toBe("/stripe-app/installed");
  });

  it("refuses a member's live install, takes a member's test install, and keeps a stranger's state from passing as none", async () => {
    signIn("u_member", "a1");
    expect(where(await installed({ state: null }))).toBe("/connect?error=owner_required");
    signIn("u_owner", "a1");
    expect(where(await installed({ state: "{}" }))).toBe("/connect?error=invalid_state");
    expect(claims()).toEqual([]);
    // A test install gets a test account of the member's own, so it needs no ownership of theirs.
    harness.grant = {
      stripeUserId: "acct_t",
      livemode: false,
      tokens: { access: "a", refresh: "r", expiresAt: 1 },
    };
    signIn("u_member", "a1");
    expect(where(await installed())).toBe("/connect?installed=1&stripe=acct_t&test=1");
  });
});

describe("approving the link at /stripe-app/authorize", () => {
  const CHALLENGE = "c".repeat(43);
  const RETURN = "https://dashboard.stripe.com/apps-oauth/foxhound";
  const ask = (extra: Record<string, string> = {}) =>
    new URLSearchParams({
      stripe_account: "acct_x",
      mode: "live",
      state: "st_1",
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      redirect_uri: RETURN,
      ...extra,
    });
  const call = async (
    kind: "loader" | "action",
    query: URLSearchParams,
    form: Record<string, string> = { intent: "allow" },
    headers: Record<string, string> = { Origin: "https://foxhoundapp.test" },
  ) => {
    const url = `https://foxhoundapp.test/stripe-app/authorize?${query}`;
    const request =
      kind === "loader"
        ? new Request(url)
        : new Request(url, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
            body: new URLSearchParams(form),
          });
    try {
      return (await authorize[kind]({ context, request, params: {} } as never)) as unknown;
    } catch (thrown) {
      return thrown;
    }
  };
  const view = (r: unknown) => (r as { data: unknown; init: { status?: number } | null }).data;
  const status = (r: unknown) => (r as { init: { status?: number } | null }).init?.status ?? 200;
  const waiting = () =>
    requestLink(
      {} as Env,
      "u_owner",
      "a1",
      { stripeAccountId: "acct_x", livemode: true },
      "sealed",
    );

  it("shows the person who asked what they approve, and sends anyone else to sign in", async () => {
    await waiting();
    const signedOut = (await call("loader", ask())) as Response;
    expect(where(signedOut)).toBe(
      `/login?next=${encodeURIComponent(`/stripe-app/authorize?${ask()}`)}`,
    );
    signIn("u_owner", "a1");
    expect(view(await call("loader", ask()))).toEqual({
      ok: true,
      email: "u_owner@test.test",
      stripeAccountId: "acct_x",
      livemode: true,
    });
    signIn("u_member", "a1");
    const member = await call("loader", ask());
    expect(status(member)).toBe(404);
    expect(view(member)).toMatchObject({ ok: false, message: expect.stringContaining("no link") });
  });

  it("says where Stripe returns the person, and offers Connect again when nothing is waiting", async () => {
    const page = (loaderData: unknown) => {
      const Page = authorize.default as unknown as (props: {
        loaderData: unknown;
        actionData: undefined;
      }) => ReactElement;
      const Stub = createRoutesStub([
        { path: "/a", Component: () => createElement(Page, { loaderData, actionData: undefined }) },
      ]);
      return renderToStaticMarkup(createElement(Stub, { initialEntries: ["/a"] }));
    };
    await waiting();
    signIn("u_owner", "a1");
    expect(page(view(await call("loader", ask())))).toContain(
      "If that isn&#x27;t acct_x, switch to it in Stripe and press Confirm again.",
    );
    signIn("u_member", "a1");
    expect(page(view(await call("loader", ask())))).toContain('href="/connect"');
  });

  it("sends a code to the Dashboard only, for the mode it names, with the app's state", async () => {
    await waiting();
    signIn("u_owner", "a1");
    const res = (await call("action", ask())) as Response;
    const back = new URL(where(res)!);
    expect(`${back.origin}${back.pathname}`).toBe(RETURN);
    expect(back.searchParams.get("state")).toBe("st_1");
    const code = back.searchParams.get("code")!;
    expect(code.length).toBeGreaterThanOrEqual(43);
    // Kept only as a hash, with the app's challenge.
    expect(
      sqlite.prepare("SELECT code, code_challenge AS c FROM stripe_app_link_claims").get(),
    ).toEqual({ code: expect.not.stringContaining(code), c: CHALLENGE });
    // Any other return address, a test-mode address for a live request, or a bad challenge is refused.
    for (const bad of [
      ask({ redirect_uri: "https://evil.example/apps-oauth/foxhound" }),
      ask({ redirect_uri: "https://dashboard.stripe.com/test/apps-oauth/foxhound" }),
      ask({ code_challenge_method: "plain" }),
      ask({ code_challenge: "short" }),
      ask({ stripe_account: "acct_x/../y" }),
      ask({ mode: "sandbox" }),
      ask({ state: "" }),
    ]) {
      expect(status(await call("loader", bad)), String(bad)).toBe(400);
      expect(status(await call("action", bad)), String(bad)).toBe(400);
    }
  });

  it("returns a test-mode request to the Dashboard's test address", async () => {
    await requestLink(
      {} as Env,
      "u_owner",
      "a1",
      { stripeAccountId: "acct_t", livemode: false },
      "s",
    );
    signIn("u_owner", "a1");
    const test = ask({
      stripe_account: "acct_t",
      mode: "test",
      redirect_uri: "https://dashboard.stripe.com/test/apps-oauth/foxhound",
    });
    const back = new URL(where((await call("action", test)) as Response)!);
    expect(back.pathname).toBe("/test/apps-oauth/foxhound");
  });

  it("answers Cancel with a refusal for the app, and issues no code", async () => {
    await waiting();
    signIn("u_owner", "a1");
    const back = new URL(where((await call("action", ask(), { intent: "deny" })) as Response)!);
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("code")).toBeNull();
    expect(sqlite.prepare("SELECT code FROM stripe_app_link_claims").get()).toEqual({ code: null });
  });

  it("issues nothing from another site, signed out, or for someone else's request", async () => {
    await waiting();
    signIn("u_owner", "a1");
    expect(status(await call("action", ask(), undefined, { Origin: "https://evil.example" }))).toBe(
      403,
    );
    expect(status(await call("action", ask(), undefined, { "Sec-Fetch-Site": "cross-site" }))).toBe(
      403,
    );
    signIn("u_member", "a1");
    expect(status(await call("action", ask()))).toBe(404);
    harness.session = null;
    expect(status(await call("action", ask()))).toBe(401);
    expect(sqlite.prepare("SELECT code FROM stripe_app_link_claims").get()).toEqual({ code: null });
  });
});
