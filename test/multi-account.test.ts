import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import { DEMO_BUSINESSES } from "~/lib/demo/constants";
import { setActiveDemoAccountCookieHeader } from "~/lib/demo/session";

import { createInMemoryDb, inMemoryMoneyWriter } from "./helpers/inmemory-db";
import { findByFile, ROUTES, routePaths } from "./helpers/route-paths";
import { addAccount, addConnection } from "./helpers/seed";

// Multi-account: the switch action, its membership check, and the switcher.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  session: null as unknown,
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/auth/session", () => ({
  getSession: async () => harness.session,
}));

const { action } = await import("~/routes/api/account-switch");
const { action: switchDemo } = await import("~/routes/api/demo-switch-account");
const { safeReturnPath, signInSessionHooks } = await import("~/lib/auth/active-account");
const { listMemberships, resolveActiveMembershipFrom } = await import("~/lib/auth/account");
const { listSwitcherAccounts } = await import("~/lib/nav/accounts.server");
const connectRoute = await import("~/routes/auth/connect");
const { ADD_ACCOUNT_PATH } = await import("~/lib/nav/paths");

const USER = "user_1";
const OTHER_USER = "user_2";

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];

beforeEach(() => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  harness.session = null;
  seedUser(USER, "owner@acme.test");
  seedUser(OTHER_USER, "other@acme.test");
});

function seedUser(id: string, email: string): void {
  sqlite
    .prepare(
      "INSERT INTO user (id, name, email, email_verified, updated_at) VALUES (?, ?, ?, 0, 0)",
    )
    .run(id, id, email);
}

const seedAccount = (id: string, name: string) => addAccount(sqlite, { id, name });

function seedMembership(opts: {
  id: string;
  accountId: string;
  userId: string | null;
  status?: string;
  role?: string;
  createdAt?: number;
}): void {
  sqlite
    .prepare(
      "INSERT INTO account_members (id, account_id, user_id, role, status, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(
      opts.id,
      opts.accountId,
      opts.userId,
      opts.role ?? "owner",
      opts.status ?? "active",
      opts.createdAt ?? 1_000,
    );
}

function seedSession(id: string, userId: string, activeAccountId: string | null = null): void {
  sqlite
    .prepare(
      "INSERT INTO session (id, expires_at, token, updated_at, user_id, active_account_id) VALUES (?, ?, ?, 0, ?, ?)",
    )
    .run(id, 9_999_999_999_999, `tok_${id}`, userId, activeAccountId);
}

function markerOf(sessionId: string): string | null {
  const row = sqlite
    .prepare("SELECT active_account_id AS m FROM session WHERE id = ?")
    .get(sessionId) as { m: string | null } | undefined;
  return row?.m ?? null;
}

function signIn(sessionId: string, userId = USER): void {
  harness.session = {
    user: { id: userId, name: userId, email: `${userId}@acme.test` },
    session: { id: sessionId, activeAccountId: markerOf(sessionId) },
  };
}

const fakeContext = {
  get(key: unknown) {
    if (key === cloudflareContext) {
      return { env: {} as Env, ctx: {} as ExecutionContext };
    }
    throw new Error("unexpected context key");
  },
} as unknown as Parameters<typeof action>[0]["context"];

const ORIGIN = "https://foxhoundapp.test";

function request(opts: {
  method?: string;
  accountId?: string;
  referer?: string;
  json?: boolean;
  emptyForm?: boolean;
}): Request {
  const headers = new Headers();
  if (opts.referer) headers.set("referer", opts.referer);
  let body: BodyInit | undefined;
  if (opts.emptyForm) {
    body = new FormData();
  } else if (opts.accountId !== undefined) {
    if (opts.json) {
      headers.set("content-type", "application/json");
      body = JSON.stringify({ accountId: opts.accountId });
    } else {
      const form = new FormData();
      form.append("accountId", opts.accountId);
      body = form;
    }
  }
  return new Request(`${ORIGIN}/api/account/switch`, {
    method: opts.method ?? "POST",
    headers,
    body,
  });
}

async function run(opts: Parameters<typeof request>[0]): Promise<Response> {
  return (await action({
    context: fakeContext,
    request: request(opts),
    params: {},
  } as never)) as unknown as Response;
}

/** Two accounts, both actively held by USER, plus one session. */
function seedTwoAccounts(): void {
  seedAccount("acct_a", "Acme A");
  seedAccount("acct_b", "Acme B");
  seedMembership({ id: "m1", accountId: "acct_a", userId: USER, createdAt: 1_000 });
  seedMembership({ id: "m2", accountId: "acct_b", userId: USER, createdAt: 2_000 });
  seedSession("sess_1", USER);
}

describe("the switch action", () => {
  it("405 for a non-POST verb", async () => {
    seedTwoAccounts();
    signIn("sess_1");
    const res = await run({ method: "PUT", accountId: "acct_b" });
    expect(res.status).toBe(405);
    expect(markerOf("sess_1")).toBeNull();
  });

  it("401 with no session, before it looks at the body or the database", async () => {
    seedTwoAccounts();
    harness.session = null;
    const res = await run({ accountId: "acct_b" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });

  it("400 with no accountId in the body", async () => {
    seedTwoAccounts();
    signIn("sess_1");
    const res = await run({ emptyForm: true });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Missing accountId" });
    expect(markerOf("sess_1")).toBeNull();
  });

  it("403 for an account the user does not hold, and the marker does not move", async () => {
    seedTwoAccounts();
    seedAccount("acct_theirs", "Someone else");
    seedMembership({ id: "m9", accountId: "acct_theirs", userId: OTHER_USER });
    signIn("sess_1");

    const res = await run({ accountId: "acct_theirs" });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Not a member of this account" });
    expect(markerOf("sess_1")).toBeNull();
  });

  it("accepts a JSON body too, and answers a fetch with the page to land on instead of a redirect", async () => {
    seedTwoAccounts();
    signIn("sess_1");
    const res = await run({ accountId: "acct_b", json: true, referer: `${ORIGIN}/disputes/a1` });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("/disputes/dashboard");
    expect(markerOf("sess_1")).toBe("acct_b");
  });
});

describe("safeReturnPath", () => {
  const SELF = `${ORIGIN}/api/account/switch`;

  it("keeps a same-origin path with its query and hash, and sends everything else to /", () => {
    expect(safeReturnPath("https://foxhoundapp.test/billing?tab=invoices#x", SELF)).toBe(
      "/billing?tab=invoices#x",
    );
    // A prefix check would have allowed the lookalike host.
    expect(safeReturnPath("https://foxhoundapp.test.evil.test/steal", SELF)).toBe("/");
    expect(safeReturnPath(null, SELF)).toBe("/");
    expect(safeReturnPath("not a url", SELF)).toBe("/");
    expect(safeReturnPath(SELF, SELF)).toBe("/");
  });

  it("leaves every page about one record for its list, and stays on a list", () => {
    const after = (path: string) => safeReturnPath(ORIGIN + path, SELF);
    const records = [...routePaths([findByFile(ROUTES, "./layouts/app-shell.tsx")!])]
      .filter((p) => p.endsWith("/:id"))
      .map((p) => [p, after(p.replace(":id", "a1?tab=2"))]);
    expect(Object.fromEntries(records)).toEqual({
      "/audit/results/:id": "/audit/dashboard",
      "/billing/invoices/:id": "/billing",
      "/disputes/:id": "/disputes/dashboard",
      "/intelligence/customers/:id": "/intelligence/customers",
      "/recovery/payments/:id": "/recovery/payments",
    });
    expect(after("/disputes/dashboard?page=2")).toBe("/disputes/dashboard?page=2");
    expect(after("/recovery/payments?status=open")).toBe("/recovery/payments?status=open");
  });

  it("answers the demo's switch too, with the cookie for the business picked", async () => {
    const business = DEMO_BUSINESSES[1]!;
    const headers = { "content-type": "application/json", referer: `${ORIGIN}/disputes/a1` };
    const body = JSON.stringify({ accountId: business.accountId });
    const request = new Request(`${ORIGIN}/api/demo/switch-account`, {
      method: "POST",
      headers,
      body,
    });
    const res = (await switchDemo({ request } as never)) as Response;
    expect(await res.text()).toBe("/disputes/dashboard");
    expect(res.headers.get("set-cookie")).toBe(setActiveDemoAccountCookieHeader(business));
  });
});

describe("active-account resolution", () => {
  it("with no marker, the earliest membership is the active one", async () => {
    seedAccount("acct_a", "Acme A");
    seedAccount("acct_b", "Acme B");
    seedMembership({ id: "m1", accountId: "acct_a", userId: USER, createdAt: 1_000 });
    seedMembership({ id: "m2", accountId: "acct_b", userId: USER, createdAt: 2_000 });

    const memberships = await listMemberships(db, USER);
    expect(resolveActiveMembershipFrom(memberships, null)?.accountId).toBe("acct_a");
    expect(resolveActiveMembershipFrom(memberships, "acct_b")?.accountId).toBe("acct_b");
    expect(resolveActiveMembershipFrom(memberships, "acct_other")?.accountId).toBe("acct_a");
  });

  it("a new sign-in starts on the account they own whose Stripe was connected last", async () => {
    seedAccount("acct_a", "Empty");
    seedAccount("acct_b", "Linked (test)");
    seedAccount("acct_c", "Older link");
    seedMembership({ id: "m1", accountId: "acct_a", userId: USER, createdAt: 1_000 });
    seedMembership({ id: "m2", accountId: "acct_b", userId: USER, createdAt: 2_000 });
    seedMembership({ id: "m3", accountId: "acct_c", userId: USER, createdAt: 3_000 });
    const before = signInSessionHooks(db).create.before;
    const row = { userId: USER, token: "t" };
    // No link yet: no marker, so the earliest account is the active one.
    expect(await before(row)).toBeUndefined();

    const link = sqlite.prepare(
      "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, is_primary, connected_at, created_at, disconnected_at) VALUES (?, ?, ?, 'app', 0, 1, ?, 1000, ?)",
    );
    link.run("l1", "acct_c", "acct_s1", 1_000, null);
    link.run("l2", "acct_b", "acct_s2", 2_000, null);
    // A disconnected one, and one on an account of somebody else's, say nothing.
    link.run("l3", "acct_a", "acct_s3", 3_000, 4_000);
    seedAccount("acct_d", "Not theirs");
    seedMembership({ id: "m4", accountId: "acct_d", userId: USER, role: "member" });
    link.run("l4", "acct_d", "acct_s4", 5_000, null);
    expect(await before(row)).toEqual({ data: { ...row, activeAccountId: "acct_b" } });

    // Gone from that account: the link before it.
    sqlite.prepare("UPDATE account_members SET status = 'removed' WHERE id = 'm2'").run();
    expect(await before(row)).toEqual({ data: { ...row, activeAccountId: "acct_c" } });
  });
});

describe("the membership rule is enforced by the migration", () => {
  const member = (id: string, accountId: string, userId: string | null, status: string) =>
    sqlite
      .prepare(
        "INSERT INTO account_members (id, account_id, user_id, role, status, created_at) VALUES (?, ?, ?, 'owner', ?, 1000)",
      )
      .run(id, accountId, userId, status);

  it("accepts two active memberships for one user on two accounts, refuses a duplicate pair", () => {
    seedAccount("acct_a", "Account A");
    seedAccount("acct_b", "Account B");
    member("m1", "acct_a", USER, "active");
    expect(() => member("m2", "acct_b", USER, "active")).not.toThrow();
    expect(() => member("m3", "acct_a", USER, "active")).toThrow(/UNIQUE constraint failed/i);
  });
});

describe("the switcher", () => {
  const connect = (id: string, accountId: string, stripeUserId: string) =>
    addConnection(sqlite, { id, accountId, stripeUserId });

  it("two memberships yield two rows, each with its own primary stripe_user_id", async () => {
    seedAccount("acct_a", "Acme");
    seedAccount("acct_b", "Globex");
    seedMembership({ id: "m1", accountId: "acct_a", userId: USER, createdAt: 1_000 });
    seedMembership({ id: "m2", accountId: "acct_b", userId: USER, createdAt: 2_000 });
    connect("c1", "acct_a", "acct_stripe_A");
    connect("c2", "acct_b", "acct_stripe_B");

    const rows = await listSwitcherAccounts(db, await listMemberships(db, USER));

    expect(rows).toEqual([
      { id: "acct_a", name: "Acme", stripeUserId: "acct_stripe_A" },
      { id: "acct_b", name: "Globex", stripeUserId: "acct_stripe_B" },
    ]);
  });
});

describe("+ Add a business", () => {
  const context = {
    get(key: unknown) {
      if (key === cloudflareContext) {
        return {
          env: {
            MONEY_WRITER: inMemoryMoneyWriter(() => sqlite).binding,
            STRIPE_APP_INSTALL_URL: "https://marketplace.stripe.com/oauth/v2/authorize",
          } as unknown as Env,
          ctx: {} as ExecutionContext,
        };
      }
      throw new Error("unexpected context key");
    },
  };

  async function run(kind: "loader" | "action", form?: Record<string, string>): Promise<unknown> {
    const url = `https://foxhoundapp.test${ADD_ACCOUNT_PATH}`;
    try {
      return await connectRoute[kind]({
        context,
        request: form
          ? new Request(url, { method: "POST", body: new URLSearchParams(form) })
          : new Request(url),
        params: {},
      } as never);
    } catch (thrown) {
      // React Router's redirect() is thrown from a loader.
      if (thrown instanceof Response) return thrown;
      throw thrown;
    }
  }

  it("sends a signed-out visitor to sign in and back to this page", async () => {
    const res = (await run("loader")) as Response;
    expect(res.headers.get("location")).toBe(`/login?next=${encodeURIComponent(ADD_ACCOUNT_PATH)}`);
  });

  it("names a new account owned by the person, makes it this sign-in's, and connects it through the app install", async () => {
    seedAccount("acct_a", "Acme");
    seedMembership({ id: "m1", accountId: "acct_a", userId: USER });
    seedSession("sess_1", USER, "acct_a");
    signIn("sess_1");
    expect(await run("loader")).toMatchObject({ adding: true, accountName: "Acme" });

    const res = (await run("action", { intent: "add-account", name: "Globex" })) as Response;
    // Straight on to the Stripe App install for it; Connect onboarding is never started.
    expect(res.headers.get("location")).toContain(
      "https://marketplace.stripe.com/oauth/v2/authorize",
    );
    const memberships = await listMemberships(db, USER);
    expect(memberships.map((m) => [m.accountName, m.role])).toEqual([
      ["Acme", "owner"],
      ["Globex", "owner"],
    ]);
    expect(markerOf("sess_1")).toBe(memberships[1].accountId);
    // Back from Stripe, and Connect again: the business just made, not a second one.
    await run("action", { intent: "add-account", name: "Globex" });
    expect(await listMemberships(db, USER)).toHaveLength(2);
    // Once that one is canceled, a new one is made.
    const madeAccounts = () => sqlite.prepare("SELECT count(*) FROM accounts").pluck().get();
    const made = madeAccounts() as number;
    sqlite.exec("UPDATE accounts SET cancelled_at = 1 WHERE name = 'Globex'");
    await run("action", { intent: "add-account", name: "Globex" });
    expect(madeAccounts()).toBe(made + 1);
    const refused = (await run("action", { intent: "add-account", name: " " })) as {
      init: { status: number };
    };
    expect(refused.init.status).toBe(400);
  });
});
