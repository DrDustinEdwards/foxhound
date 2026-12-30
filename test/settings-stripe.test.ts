import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { merchantContext } from "./helpers/merchant-context";
import { addAccount, addConnection } from "./helpers/seed";
import { createInMemoryDb } from "./helpers/inmemory-db";

const harness = vi.hoisted(() => ({
  db: null as unknown,
  deauthorizeThrows: false,
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/stripe/connect", () => ({
  deauthorizeConnectedAccount: async () => {
    // The real function builds its Stripe client outside its own try, so a bad
    // key or config throws here rather than returning { ok: false }.
    if (harness.deauthorizeThrows) throw new Error("STRIPE_SECRET_KEY is not set");
    return { ok: true };
  },
}));

const route = await import("~/routes/app/settings/stripe");
const { action, loader } = route;

const ACTIVE = "acct_active";
const OTHER = "acct_other";

let sqlite: Database.Database;

const ctxFor = (role = "owner") =>
  merchantContext({ accountId: ACTIVE, accountName: "Active Co", role });

async function post(fields: Record<string, string>, role = "owner"): Promise<unknown> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return action({
    context: ctxFor(role),
    request: new Request("https://foxhoundapp.test/settings/stripe", {
      method: "POST",
      body: form,
    }),
    params: {},
  } as never);
}

type Answer = { data: { ok: boolean; warning?: string }; init?: { status?: number } };

const seedConnection = (id: string, accountId: string) =>
  addConnection(sqlite, { id, accountId, stripeAccessToken: null });

function disconnectedAt(id: string): number | null {
  return (
    sqlite.prepare("SELECT disconnected_at AS d FROM stripe_connections WHERE id = ?").get(id) as {
      d: number | null;
    }
  ).d;
}

beforeEach(() => {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  harness.deauthorizeThrows = false;
  addAccount(sqlite, { id: ACTIVE, name: "Active Co" });
  addAccount(sqlite, { id: OTHER, name: "Other" });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function render(role: string): Promise<string> {
  const loaderData = await loader({
    context: ctxFor(role),
    request: new Request("https://x/settings/stripe"),
    params: {},
  } as never);
  const Page = route.default as unknown as (props: { loaderData: unknown }) => ReactElement;
  const Stub = createRoutesStub([
    { path: "/settings/stripe", Component: () => createElement(Page, { loaderData }) },
  ]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: ["/settings/stripe"] }));
}

describe("stripe connect buttons", () => {
  it("are shown to the owner only, with no account connected and with one", async () => {
    expect(await render("owner")).toContain("Connect Stripe");
    expect(await render("member")).not.toContain("Connect Stripe");
    seedConnection("c_mine", ACTIVE);
    expect(await render("owner")).toContain("Add Stripe account");
    expect(await render("member")).not.toContain("Add Stripe account");
  });
});

describe("stripe disconnect", () => {
  it("disconnects the named connection and goes back to /settings, leaving the account none live", async () => {
    seedConnection("c_mine", ACTIVE);
    const res = (await post({ _action: "disconnect-stripe", connectionId: "c_mine" })) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/settings");
    expect(disconnectedAt("c_mine")).not.toBeNull();

    const loaded = (await loader({
      context: ctxFor(),
      request: new Request("https://x/settings/stripe"),
      params: {},
    } as never)) as { connections: unknown[] };
    expect(loaded.connections).toEqual([]);
  });

  it("refuses a missing id, a member, and another account's connection, and writes nothing", async () => {
    seedConnection("c_mine", ACTIVE);
    seedConnection("c_theirs", OTHER);

    const noId = (await post({ _action: "disconnect-stripe" })) as Answer;
    expect(noId.init?.status).toBe(400);
    const member = (await post(
      { _action: "disconnect-stripe", connectionId: "c_mine" },
      "member",
    )) as Answer;
    expect(member.init?.status).toBe(403);
    const theirs = (await post({
      _action: "disconnect-stripe",
      connectionId: "c_theirs",
    })) as Answer;
    expect(theirs.init?.status).toBe(403);

    expect(disconnectedAt("c_mine")).toBeNull();
    expect(disconnectedAt("c_theirs")).toBeNull();
  });

  it("a revoke that throws after the commit says the true state: disconnected, with a warning", async () => {
    // The local write stands; only Stripe's revoke failed.
    seedConnection("c_mine", ACTIVE);
    harness.deauthorizeThrows = true;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = (await post({ _action: "disconnect-stripe", connectionId: "c_mine" })) as Answer;
    expect(disconnectedAt("c_mine")).not.toBeNull();
    expect(res.init?.status ?? 200).toBe(200);
    expect(res.data.ok).toBe(true);
    expect(res.data.warning).toContain("Revoking access at Stripe did not complete");
    // The scrubbed message, never the error itself, which can carry a query's values.
    expect(logged.mock.calls.flat().filter((part) => part instanceof Error)).toEqual([]);
  });

  it("disconnecting a Stripe App install says the app is still installed at Stripe", async () => {
    seedConnection("c_mine", ACTIVE);
    sqlite.prepare("UPDATE stripe_connections SET kind = 'app' WHERE id = 'c_mine'").run();
    const res = (await post({ _action: "disconnect-stripe", connectionId: "c_mine" })) as Answer;
    expect(disconnectedAt("c_mine")).not.toBeNull();
    expect(res.data.warning).toContain("still installed in your Stripe account");
  });
});
