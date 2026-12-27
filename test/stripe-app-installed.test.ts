import type Database from "better-sqlite3";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import { createInMemoryDb, inMemoryMoneyWriter } from "./helpers/inmemory-db";

// /stripe-app/installed attaches an install only for the signed-in owner who started it, in the browser that started
// it, for the account it was started on. Any other arrival records at most an ask to link, and attaches nothing.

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

const { loader, action } = await import("~/routes/stripe-app/installed");
const { appOnboardingUrl } = await import("~/lib/stripe-app/install");
const authorize = await import("~/routes/stripe-app/authorize");
const { pendingClaim } = await import("~/lib/stripe-app/claims.server");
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
  // The owner's sign-in, live, so the app in Stripe would show the ask it makes (pendingClaim).
  sqlite
    .prepare(
      "INSERT INTO session (id, expires_at, token, updated_at, user_id) VALUES ('s_u_owner', ?, 'tok_owner', 0, 'u_owner')",
    )
    .run(Date.now() + 3_600_000);
  sqlite
    .prepare(
      "INSERT INTO account_members (id, account_id, user_id, role, status, created_at) VALUES ('m1','a1','u_owner','owner','active',1000), ('m2','a1','u_member','member','active',1000)",
    )
    .run();
});

const waitUntil = vi.fn();
const moneyEnv = () =>
  ({ MONEY_WRITER: inMemoryMoneyWriter(() => sqlite).binding }) as unknown as Env;
const context = {
  get(key: unknown) {
    if (key === cloudflareContext) return { env: moneyEnv(), ctx: { waitUntil } };
    throw new Error("unexpected context key");
  },
} as unknown as Parameters<typeof loader>[0]["context"];

async function installed(
  opts: {
    action?: string;
    /** The account Connect was pressed on; the active one unless a test says otherwise. */
    startedOn?: string | null;
    fromStripe?: boolean;
    state?: string | null;
    cookie?: string;
    cookieName?: string;
    code?: string | null;
    error?: string;
    /** More of the browser's cookies, as a Cookie header's text. */
    jar?: string;
  } = {},
): Promise<Response> {
  const signedIn = harness.session as {
    user: { id: string };
    session: { activeAccountId: string | null };
  } | null;
  const minted = buildConnectState(
    (opts.action ?? CONNECT_ACTION) as never,
    signedIn?.user.id ?? null,
    {
      accountId: opts.startedOn === undefined ? signedIn?.session.activeAccountId : opts.startedOn,
      fromStripe: opts.fromStripe,
    },
  );
  const url = new URL("https://foxhoundapp.test/stripe-app/installed");
  if (opts.code !== null) url.searchParams.set("code", opts.code ?? "ac_1");
  if (opts.state !== null) url.searchParams.set("state", opts.state ?? minted);
  if (opts.error) url.searchParams.set("error", opts.error);
  const jar = [
    `${opts.cookieName ?? STRIPE_OAUTH_STATE_COOKIE}=${encodeURIComponent(opts.cookie ?? minted)}`,
  ];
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
const connections = () =>
  sqlite
    .prepare(
      "SELECT account_id AS a, stripe_user_id AS u, livemode AS l, stripe_access_token AS t FROM stripe_connections WHERE disconnected_at IS NULL",
    )
    .all();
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

/** The Dashboard page Foxhound returns a person to once their ask is recorded: the app's onboarding modal on the
 *  Stripe account's home, test mode under /test (docs.stripe.com/stripe-apps/deep-links). */
const BACK_LIVE = "https://dashboard.stripe.com/acct_x/dashboard?apps[foxhound][modal]=";
const BACK_TEST = "https://dashboard.stripe.com/acct_t/test/dashboard?apps[foxhound][modal]=";
const CONFIRM_PAGE = "/stripe-app/installed";

/** The confirm page's data for this browser's held install (its loader with no code), or the response it sent. */
async function confirmPage(jar: string | null): Promise<Response | Record<string, unknown>> {
  const res = (await installed({ code: null, state: null, cookie: "", jar: jar ?? undefined })) as
    | Response
    | { data: Record<string, unknown> };
  return res instanceof Response ? res : res.data;
}

/** Press a button on the confirm page: a form post to /stripe-app/installed from this origin unless `headers` says. */
async function pressConfirm(
  jar: string | null,
  intent: "link" | "cancel",
  headers: Record<string, string> = { Origin: "https://foxhoundapp.test" },
): Promise<Response | { data: unknown; init: { status?: number } | null }> {
  const request = new Request("https://foxhoundapp.test/stripe-app/installed", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...(jar ? { cookie: jar } : {}),
      ...headers,
    },
    body: new URLSearchParams({ intent }),
  });
  try {
    return (await action({ context, request, params: {} } as never)) as never;
  } catch (thrown) {
    return thrown as Response;
  }
}

const pending = () =>
  pendingClaim({} as Env, { stripeAccountId: "acct_x", livemode: true }).then(
    (c) => c?.email ?? null,
  );

describe("finishing a Stripe App install started on /connect", () => {
  it("attaches the owner's install in one trip, with its sealed tokens, clears any ask waiting on it, and goes to /setup", async () => {
    signIn("u_owner", "a1");
    await requestLink(
      {} as Env,
      "u_member",
      "a1",
      { stripeAccountId: "acct_x", livemode: false },
      "s",
    );
    sqlite.prepare("UPDATE stripe_app_link_claims SET livemode = 1").run();
    const res = await installed();
    expect(where(res)).toBe("/setup?connected=here");
    // The state is spent.
    expect(res.headers.getSetCookie().join()).toMatch(/__Host-stripe_oauth_state=;[^,]*Max-Age=0/);
    expect([harness.exchanges, waitUntil.mock.calls.length]).toEqual([["ac_1"], 1]);
    expect(connections()).toEqual([{ a: "a1", u: "acct_x", l: 1, t: "sealed-new" }]);
    expect(claims()).toEqual([]);
    // Who they are in Stripe is not known here, so nobody may approve a dispute there yet.
    expect(sqlite.prepare("SELECT count(*) AS n FROM stripe_app_users").get()).toEqual({ n: 0 });
  });

  it("renews the one connection when the same person's two tabs finish at once, and refuses a second live Stripe account", async () => {
    signIn("u_owner", "a1");
    const both = await Promise.all([installed(), installed()]);
    expect(both.map(where)).toEqual(["/setup?connected=here", "/setup?connected=here"]);
    expect(connections()).toHaveLength(1);
    harness.grant = { ...(harness.grant as object), stripeUserId: "acct_second" };
    expect(where(await installed())).toBe("/connect?error=has_stripe");
    expect(connections()).toHaveLength(1);
  });

  it("offers the way back to someone who started from the app in Stripe", async () => {
    signIn("u_owner", "a1");
    expect(where(await installed({ fromStripe: true }))).toBe("/setup?connected=stripe");
  });

  it("asks which account is meant when another became active since Connect was pressed, and attaches nothing", async () => {
    sqlite.prepare("INSERT INTO accounts (id, name, created_at) VALUES ('a2','Second',1000)").run();
    sqlite
      .prepare(
        "INSERT INTO account_members (id, account_id, user_id, role, status, created_at) VALUES ('m3','a2','u_owner','owner','active',1000)",
      )
      .run();
    signIn("u_owner", "a2");
    for (const startedOn of ["a1", null]) {
      const res = await installed({ startedOn });
      expect(where(res)).toBe(CONFIRM_PAGE);
      expect(await confirmPage(heldCookie(res))).toMatchObject({ accountName: "Second" });
    }
    expect(connections()).toEqual([]);
  });

  it("gives a test install a test account of its own, active for this sign-in, with recovery off", async () => {
    harness.grant = {
      stripeUserId: "acct_t",
      livemode: false,
      tokens: { access: "a", refresh: "r", expiresAt: 1 },
    };
    signIn("u_owner", "a1");
    expect(where(await installed())).toBe("/setup?connected=here");
    const [made] = connections() as { a: string }[];
    expect(made).toMatchObject({ u: "acct_t", l: 0 });
    expect(made.a).not.toBe("a1");
    expect(
      sqlite
        .prepare("SELECT billing_exempt AS b, live_sends_enabled AS s FROM accounts WHERE id = ?")
        .get(made.a),
    ).toEqual({ b: 1, s: 0 });
    expect(
      sqlite.prepare("SELECT active_account_id AS a FROM session WHERE id = 's_u_owner'").get(),
    ).toEqual({ a: made.a });
  });

  it("attaches nothing and records no ask for a state that is not this person's, this browser's, or the connect flow's: the install waits on the confirm page", async () => {
    signIn("u_owner", "a1");
    const started = buildConnectState(CONNECT_ACTION, "u_member", { accountId: "a1" });
    for (const res of [
      await installed({ cookie: "forged" }),
      await installed({ action: AUDIT_ACTION }),
      await installed({ state: "{}" }),
      // Started by one person, finished by another in the same browser.
      await installed({ state: started, cookie: started }),
      // A state cookie a sibling subdomain could have set.
      await installed({ cookieName: "__Secure-stripe_oauth_state" }),
    ]) {
      expect(where(res)).toBe(CONFIRM_PAGE);
      expect(heldCookie(res)).not.toBeNull();
    }
    // A test install, which joins no account, is held to the same person too.
    harness.grant = { ...(harness.grant as object), stripeUserId: "acct_t", livemode: false };
    expect(where(await installed({ state: started, cookie: started }))).toBe(CONFIRM_PAGE);
    expect(claims()).toEqual([]);
    expect(connections()).toEqual([]);
    expect(await pending()).toBeNull();
  });

  it("sends Stripe's refusal and a member's live install back to /connect, and holds a live install while a person with no account names one", async () => {
    signIn("u_owner", "a1");
    expect(where(await installed({ error: "access_denied" }))).toBe("/connect?error=denied");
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

    expect(where(await installed())).toBe("/setup?connected=here");
    expect(token()).toBe("sealed-new");
    expect(claims()).toEqual([]);
    // A grant without a publishable key leaves the known one.
    expect(key()).toBe("pk_live_old");

    harness.grant = {
      stripeUserId: "acct_x",
      livemode: true,
      tokens: { access: "at", refresh: "rt", expiresAt: 1, publishableKey: "pk_live_new" },
    };
    expect(where(await installed())).toBe("/setup?connected=here");
    expect(key()).toBe("pk_live_new");
  });
});

describe("an install that did not start on /connect (a code with no state) waits for the signed-in person to confirm it", () => {
  it("is held for the signed-out browser, and only a same-origin press by whoever signs in there makes it their ask", async () => {
    const res = await installed({ state: null });
    expect(where(res)).toBe(SIGN_IN_TO_TAKE);
    expect(harness.exchanges).toEqual(["ac_1"]);
    expect(held()).toEqual([{ u: "acct_x", l: 1, t: "sealed-new" }]);
    const jar = heldCookie(res)!;
    expect(res.headers.getSetCookie().join("\n")).toMatch(
      /__Host-fh_held_install=[^;]+;.*HttpOnly/,
    );

    // Coming back signed in shows what would be linked to what, and records nothing: the app in Stripe shows no
    // email until the person presses Link.
    signIn("u_owner", "a1");
    expect(await confirmPage(jar)).toEqual({
      stripeAccountId: "acct_x",
      livemode: true,
      email: "u_owner@test.test",
      accountName: "Acme",
      renews: false,
    });
    expect(claims()).toEqual([]);
    expect(await pending()).toBeNull();

    // A post from another site, or with no held install, takes nothing.
    const crossSite = await pressConfirm(jar, "link", { Origin: "https://evil.example" });
    expect((crossSite as { init: { status?: number } }).init.status).toBe(403);
    const fetchSite = await pressConfirm(jar, "link", { "Sec-Fetch-Site": "cross-site" });
    expect((fetchSite as { init: { status?: number } }).init.status).toBe(403);
    expect(held()).toHaveLength(1);

    const linked = (await pressConfirm(jar, "link")) as Response;
    expect(where(linked)).toBe(BACK_LIVE);
    expect(heldCookie(linked)).toBeNull();
    expect(claims()).toEqual([{ u: "acct_x", t: "sealed-new", p: "u_owner" }]);
    expect(await pending()).toBe("o@t.test");
    expect(held()).toEqual([]);
    expect(where((await pressConfirm(jar, "link")) as Response)).toBe(
      "/connect?error=install_expired",
    );
  });

  it("is held, not claimed, even for a person already signed in, until they press Link", async () => {
    signIn("u_owner", "a1");
    const res = await installed({ state: null });
    expect(where(res)).toBe(CONFIRM_PAGE);
    expect(claims()).toEqual([]);
    expect(await pending()).toBeNull();
    expect(await confirmPage(heldCookie(res))).toMatchObject({ stripeAccountId: "acct_x" });
  });

  it("renews an install already linked to this person when they press Link, and sends them back to Stripe", async () => {
    signIn("u_owner", "a1");
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, is_primary, connected_at, created_at, stripe_access_token) VALUES ('c1','a1','acct_x','app',1,1,1000,1000,'old')",
      )
      .run();
    const jar = heldCookie(await installed({ state: null }));
    expect(await confirmPage(jar)).toMatchObject({ stripeAccountId: "acct_x", renews: true });
    const accessToken = () =>
      (
        sqlite.prepare("SELECT stripe_access_token AS t FROM stripe_connections").get() as {
          t: string;
        }
      ).t;
    expect(accessToken()).toBe("old");

    const renewed = (await pressConfirm(jar, "link")) as Response;
    expect(where(renewed)).toBe(BACK_LIVE);
    expect(accessToken()).toBe("sealed-new");
    expect(claims()).toEqual([]);
    expect(held()).toEqual([]);
  });

  it("is thrown away by Cancel", async () => {
    signIn("u_owner", "a1");
    const jar = heldCookie(await installed({ state: null }));
    const canceled = (await pressConfirm(jar, "cancel")) as Response;
    expect(where(canceled)).toBe("/connect");
    expect(heldCookie(canceled)).toBeNull();
    expect(held()).toEqual([]);
    expect(claims()).toEqual([]);
  });

  it("says plainly when this browser holds no install, as when it was approved in another browser, and offers to connect again", async () => {
    await installed({ state: null });
    signIn("u_member", "a1");
    expect(where((await confirmPage(null)) as Response)).toBe("/connect?error=install_not_here");
    expect(where((await confirmPage("__Host-fh_held_install=guess")) as Response)).toBe(
      "/connect?error=install_expired",
    );
    expect(held()).toHaveLength(1);
  });

  it("reads only the __Host- cookie, never a __Secure- one a sibling page could have set", async () => {
    const jar = heldCookie(await installed({ state: null }))!;
    signIn("u_owner", "a1");
    const secure = jar.replace("__Host-", "__Secure-");
    expect(where((await confirmPage(secure)) as Response)).toBe("/connect?error=install_not_here");
    expect(where((await pressConfirm(secure, "link")) as Response)).toBe(
      "/connect?error=install_not_here",
    );
    expect(held()).toHaveLength(1);
  });

  it("is no one's after 30 minutes, and its expired row is deleted when it is asked for", async () => {
    const res = await installed({ state: null });
    sqlite.prepare("UPDATE stripe_app_held_installs SET created_at = created_at - 1800000").run();
    signIn("u_owner", "a1");
    expect(where((await confirmPage(heldCookie(res))) as Response)).toBe(
      "/connect?error=install_expired",
    );
    expect(held()).toEqual([]);
    expect(claims()).toEqual([]);
  });

  it("names a new test account for a test install by someone with no account, and returns them to test mode", async () => {
    harness.grant = {
      stripeUserId: "acct_t",
      livemode: false,
      tokens: { access: "a", refresh: "r", expiresAt: 1 },
    };
    signIn("u_none", null);
    const jar = heldCookie(await installed({ state: null }));
    expect(await confirmPage(jar)).toMatchObject({
      stripeAccountId: "acct_t",
      livemode: false,
      accountName: null,
      renews: false,
    });
    expect(where((await pressConfirm(jar, "link")) as Response)).toBe(BACK_TEST);
    expect(claims()).toEqual([{ u: "acct_t", t: "sealed-new", p: "u_none" }]);
  });

  it("waits while a person with no account names one, then shows them the confirm page", async () => {
    signIn("u_none", null);
    const res = await installed({ state: null });
    const jar = heldCookie(res)!;
    const page = (await confirmPage(jar)) as Response;
    expect(where(page)).toBe("/connect");
    // The held install outlives the detour.
    expect(page.headers.getSetCookie().join("\n")).not.toMatch(/fh_held_install=;/);
    expect(held()).toHaveLength(1);
    const { action: connectAction } = await import("~/routes/auth/connect");
    const env = { MONEY_WRITER: inMemoryMoneyWriter(() => sqlite).binding } as unknown as Env;
    const named = (await connectAction({
      context: { get: () => ({ env, ctx: { waitUntil } }) },
      request: new Request("https://foxhoundapp.test/connect", {
        method: "POST",
        headers: { cookie: jar },
        body: new URLSearchParams({ name: "New Co" }),
      }),
      params: {},
    } as never)) as Response;
    expect(named.headers.get("location")).toBe(CONFIRM_PAGE);
  });

  it("refuses a member's live install on the confirm page and throws it away, and a stranger's held install the same", async () => {
    signIn("u_member", "a1");
    const jar = heldCookie(await installed({ state: null }));
    expect(where((await confirmPage(jar)) as Response)).toBe("/connect?error=owner_required");
    expect(held()).toEqual([]);

    sqlite.prepare("INSERT INTO accounts (id, name, created_at) VALUES ('a2','Other',1000)").run();
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, is_primary, connected_at, created_at, stripe_access_token) VALUES ('c2','a2','acct_x','app',1,1,1000,1000,'old')",
      )
      .run();
    signIn("u_owner", "a1");
    const other = heldCookie(await installed({ state: null }));
    expect(where((await confirmPage(other)) as Response)).toBe(
      "/connect?error=stripe_account_already_connected",
    );
    expect(held()).toEqual([]);
  });
});

describe("the confirm page and the way back to Stripe", () => {
  it("opens the app's onboarding in the Dashboard of the account and mode, and drops an id that is not a Stripe account's", () => {
    expect(appOnboardingUrl("acct_x", true)).toBe(BACK_LIVE);
    expect(appOnboardingUrl("acct_t", false)).toBe(BACK_TEST);
    expect(appOnboardingUrl("evil.example/x", true)).toBe(
      "https://dashboard.stripe.com/dashboard?apps[foxhound][modal]=",
    );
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
      linked: null,
      email: "u_owner@test.test",
      stripeAccountId: "acct_x",
      livemode: true,
    });
    signIn("u_member", "a1");
    const member = await call("loader", ask());
    expect(status(member)).toBe(404);
    expect(view(member)).toMatchObject({
      ok: false,
      message: expect.stringContaining("It may have expired"),
    });
  });

  it("asks the owner of a linked account whether they are approving its disputes in Stripe", async () => {
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, is_primary, connected_at, created_at) VALUES ('c_x', 'a1', 'acct_x', 'app', 1, 1, 1000, 1000)",
      )
      .run();
    signIn("u_owner", "a1");
    expect(view(await call("loader", ask()))).toHaveProperty("linked.name");
    const back = new URL(where((await call("action", ask())) as Response)!);
    expect(back.searchParams.get("code")).toBeTruthy();
    // It carries no tokens, so it can attach nothing.
    const token = sqlite.prepare("SELECT stripe_token FROM stripe_app_link_claims").pluck().get();
    expect(token).toBe("");
    signIn("u_member", "a1");
    expect(status(await call("loader", ask()))).toBe(404);
    expect(status(await call("action", ask()))).toBe(404);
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
      "If that is not account ID acct_x, switch to it in Stripe and press Confirm again.",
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

describe("the pages that send a person back to Stripe with a native form", () => {
  it("allow that form's redirect in form-action, so the browser does not cancel the POST", async () => {
    const { withSecurityHeaders } = await import("~/lib/http/content-security-policy");
    for (const path of ["/stripe-app/authorize", "/stripe-app/installed", "/connect"]) {
      const csp =
        withSecurityHeaders(
          new Response("<html></html>", { headers: { "content-type": "text/html" } }),
          new Request(`https://foxhoundapp.com${path}`),
          "YWJjZGVmZ2hpamtsbW5vcA==",
        ).headers.get("content-security-policy") ?? "";
      const formAction =
        csp
          .split(";")
          .map((d) => d.trim())
          .find((d) => d.startsWith("form-action ")) ?? "";
      // The Dashboard (the approve page's redirect_uri and appOnboardingUrl) and the Marketplace install link.
      expect(formAction).toContain("https://dashboard.stripe.com");
      expect(formAction).toContain("https://marketplace.stripe.com");
    }
  });
});
