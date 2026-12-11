import type Database from "better-sqlite3";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import { createInMemoryDb } from "./helpers/inmemory-db";

// The Connect Stripe button sends an account owner to Foxhound's Stripe App install link, carrying a state that is
// also in an HttpOnly cookie, and shows the loader's flags for the page around it.

const harness = vi.hoisted(() => ({ db: null as unknown, session: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/auth/session", () => ({ getSession: async () => harness.session }));

const connectRoute = await import("~/routes/auth/connect");
const { action, loader } = connectRoute;
const { buildAppInstallUrl, installPlaces, isInstallPlace } =
  await import("~/lib/stripe-app/install");
const { parseConnectState, CONNECT_ACTION } = await import("~/lib/stripe/connect-state");

const INSTALL =
  "https://marketplace.stripe.com/oauth/v2/authorize?client_id=ca_app&redirect_uri=https%3A%2F%2Ffoxhoundapp.com%2Fstripe-app%2Finstalled";
let sqlite: Database.Database;

function signIn(userId: string) {
  harness.session = {
    user: { id: userId, name: userId, email: `${userId}@t.test` },
    session: { id: `s_${userId}`, activeAccountId: "a1" },
  };
}

beforeEach(() => {
  let db;
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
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

const context = (env: Partial<Env>) =>
  ({
    get(key: unknown) {
      if (key === cloudflareContext) return { env, ctx: {} };
      throw new Error("unexpected context key");
    },
  }) as never;
const call = async (
  fn: typeof action | typeof loader,
  env: Partial<Env>,
  query = "",
  place = "live",
) => {
  try {
    return await fn({
      request: new Request(`https://foxhoundapp.test/connect${query}`, {
        method: "POST",
        body: new URLSearchParams({ place }),
      }),
      context: context(env),
      params: {},
    } as never);
  } catch (thrown) {
    return thrown;
  }
};

describe("the install link", () => {
  it("adds the state to the dashboard's link, and is absent when none is set", () => {
    const url = new URL(buildAppInstallUrl({ STRIPE_APP_INSTALL_URL: INSTALL } as Env, "s1")!);
    expect(url.searchParams.get("client_id")).toBe("ca_app");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://foxhoundapp.com/stripe-app/installed",
    );
    expect(url.searchParams.get("state")).toBe("s1");
    expect(buildAppInstallUrl({} as Env, "s1")).toBeNull();
  });

  it("has a link for each place Stripe installs an app, and offers only the ones that are set", () => {
    const env = {
      STRIPE_APP_INSTALL_URL: INSTALL,
      STRIPE_APP_TEST_INSTALL_URL: `${INSTALL}&mode=test`,
      STRIPE_APP_SANDBOX_INSTALL_URL: `${INSTALL}&mode=sandbox`,
    } as Env;
    expect(installPlaces(env)).toEqual(["live", "test", "sandbox"]);
    expect(installPlaces({ STRIPE_APP_INSTALL_URL: INSTALL } as Env)).toEqual(["live"]);
    expect(new URL(buildAppInstallUrl(env, "s", "test")!).searchParams.get("mode")).toBe("test");
    expect(new URL(buildAppInstallUrl(env, "s", "sandbox")!).searchParams.get("mode")).toBe(
      "sandbox",
    );
    expect(buildAppInstallUrl({ STRIPE_APP_INSTALL_URL: INSTALL } as Env, "s", "test")).toBeNull();
    expect(isInstallPlace("test")).toBe(true);
    expect(isInstallPlace("elsewhere")).toBe(false);
  });
});

describe("Connect Stripe", () => {
  it("sends a signed-out visitor to sign in and back to this page", async () => {
    harness.session = null;
    for (const fn of [loader, action]) {
      const res = (await call(fn, {}, "?place=test")) as Response;
      expect(res.headers.get("location")).toBe(
        `/login?next=${encodeURIComponent("/connect?place=test")}`,
      );
    }
  });

  it("sends an owner to the install link with a state held in a cookie", async () => {
    signIn("u_owner");
    const res = (await call(action, { STRIPE_APP_INSTALL_URL: INSTALL })) as Response;
    const target = new URL(res.headers.get("location")!);
    expect(target.origin + target.pathname).toBe(
      "https://marketplace.stripe.com/oauth/v2/authorize",
    );
    const state = target.searchParams.get("state")!;
    expect(parseConnectState(state)).toMatchObject({ action: CONNECT_ACTION, userId: "u_owner" });
    expect(res.headers.get("set-cookie")).toContain(encodeURIComponent(state));
  });

  it("sends the owner to the link of the place the button named, and to live mode for any other word", async () => {
    signIn("u_owner");
    const env = {
      STRIPE_APP_INSTALL_URL: INSTALL,
      STRIPE_APP_TEST_INSTALL_URL: `${INSTALL}&mode=test`,
      STRIPE_APP_SANDBOX_INSTALL_URL: `${INSTALL}&mode=sandbox`,
    };
    const mode = async (place: string) =>
      new URL(
        ((await call(action, env, "", place)) as Response).headers.get("location")!,
      ).searchParams.get("mode");
    expect(await mode("test")).toBe("test");
    expect(await mode("sandbox")).toBe("sandbox");
    expect(await mode("elsewhere")).toBeNull();
    // A place whose link is not set is refused, never swapped for live mode.
    const unset = (await call(action, { STRIPE_APP_INSTALL_URL: INSTALL }, "", "test")) as {
      init: { status: number };
    };
    expect(unset.init.status).toBe(400);
  });

  it("refuses a member, and says so when no install link is configured", async () => {
    signIn("u_member");
    const refused = (await call(action, { STRIPE_APP_INSTALL_URL: INSTALL })) as {
      init: { status: number };
    };
    expect(refused.init.status).toBe(403);
    signIn("u_owner");
    const unset = (await call(action, {})) as { init: { status: number } };
    expect(unset.init.status).toBe(400);
  });

  it("starts no live install from a test account, says why, and still starts a test one", async () => {
    signIn("u_owner");
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, is_primary, connected_at, disconnected_at, created_at) VALUES ('c_test','a1','acct_t','app',0,1,1000,2000,1000)",
      )
      .run();
    const env = {
      STRIPE_APP_INSTALL_URL: INSTALL,
      STRIPE_APP_TEST_INSTALL_URL: `${INSTALL}&mode=test`,
    };
    const refused = (await call(action, env)) as {
      init: { status: number };
      data: { error: string };
    };
    expect(refused.init.status).toBe(409);
    expect(refused.data.error).toContain("This is your test account");
    const test = (await call(action, env, "", "test")) as Response;
    expect(new URL(test.headers.get("location")!).searchParams.get("mode")).toBe("test");
    expect(await call(loader, env)).toMatchObject({ testAccount: true });

    sqlite.prepare("DELETE FROM stripe_connections").run();
    expect(await call(loader, env)).toMatchObject({ testAccount: false });
  });

  it("tells the page whether the link is set and whether an install is waiting on the app's confirm", async () => {
    signIn("u_owner");
    expect(await call(loader, { STRIPE_APP_INSTALL_URL: INSTALL }, "?installed=1")).toMatchObject({
      places: ["live"],
      installed: true,
      appUrl: "https://dashboard.stripe.com/apps/installed/foxhound",
    });
    // The link opens the app where it was installed; an id that is not a Stripe account's is dropped.
    expect(await call(loader, {}, "?installed=1&stripe=acct_1Ab&test=1")).toMatchObject({
      appUrl: "https://dashboard.stripe.com/acct_1Ab/test/apps/installed/foxhound",
    });
    expect(await call(loader, {}, "?installed=1&stripe=evil.example/x")).toMatchObject({
      appUrl: "https://dashboard.stripe.com/apps/installed/foxhound",
    });
    expect(await call(loader, {})).toMatchObject({ places: [], installed: false });
  });
});

const ALL_PLACES = {
  STRIPE_APP_INSTALL_URL: INSTALL,
  STRIPE_APP_TEST_INSTALL_URL: `${INSTALL}&mode=test`,
  STRIPE_APP_SANDBOX_INSTALL_URL: `${INSTALL}&mode=sandbox`,
};

/** The page as the browser gets it, for the signed-in person and this query. */
async function page(query = "") {
  const Page = connectRoute.default as unknown as (props: {
    loaderData: unknown;
    actionData: undefined;
  }) => ReactElement;
  const loaderData = await call(loader, ALL_PLACES, query);
  const Stub = createRoutesStub([
    {
      path: "/connect",
      Component: () => createElement(Page, { loaderData, actionData: undefined }),
    },
  ]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: ["/connect"] }));
}

/** The install buttons' places, in the order shown; the first is the primary one. */
const buttons = (html: string) =>
  [...html.matchAll(/<button value="(\w+)"[^>]*name="place"/g)].map((m) => m[1]);

describe("the connect page", () => {
  it("still offers test mode and a sandbox once the account holds a connection", async () => {
    signIn("u_owner");
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, is_primary, connected_at, created_at) VALUES ('c1','a1','acct_live','app',1,1,1000,1000)",
      )
      .run();
    const html = await page();
    expect(html).toContain("Stripe connected");
    expect(buttons(html)).toEqual(["test", "sandbox"]);
    expect(html).toContain("/connect/additional");
    // And for a test account that holds its test install: the other test places, and no live account to add to it.
    sqlite.prepare("UPDATE stripe_connections SET livemode = 0").run();
    const test = await page();
    expect(buttons(test)).toEqual(["test", "sandbox"]);
    expect(test).not.toContain("/connect/additional");
  });

  it("puts the place the visitor came for first, and says which to choose", async () => {
    signIn("u_owner");
    expect(buttons(await page())).toEqual(["live", "test", "sandbox"]);
    const html = await page("?place=sandbox");
    expect(buttons(html)).toEqual(["sandbox", "live", "test"]);
    expect(html).toMatch(/Installed it in test mode or a sandbox\? Choose that one/);
    expect(buttons(await page("?place=elsewhere"))).toEqual(["live", "test", "sandbox"]);
  });

  it("offers a member and a person with no account the test places, which need no account of theirs", async () => {
    signIn("u_member");
    expect(buttons(await page())).toEqual(["test", "sandbox"]);
    signIn("u_none");
    const html = await page("?place=test");
    expect(html).toContain("Name your account");
    expect(buttons(html)).toEqual(["test", "sandbox"]);
    const started = (await call(action, ALL_PLACES, "", "test")) as Response;
    expect(new URL(started.headers.get("location")!).searchParams.get("mode")).toBe("test");
    expect(sqlite.prepare("SELECT count(*) AS n FROM accounts").get()).toEqual({ n: 1 });
  });

  it("says how long the request waits, once approved on Stripe", async () => {
    signIn("u_owner");
    expect(await page("?installed=1&stripe=acct_1&test=1")).toContain(
      "The request waits 30 minutes",
    );
  });
});
