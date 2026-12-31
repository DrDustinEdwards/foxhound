import type Database from "better-sqlite3";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addTool, ENCRYPTION } from "./helpers/integrations";
import { merchantContext } from "./helpers/merchant-context";
import { addAccount } from "./helpers/seed";

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const route = await import("~/routes/app/settings/integrations");

let sqlite: Database.Database;
beforeEach(() => {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  addAccount(sqlite, { id: "acct_1" });
  addAccount(sqlite, { id: "acct_2" });
});
afterEach(() => vi.unstubAllGlobals());

const context = (role: string) =>
  merchantContext({ accountId: "acct_1", role, env: ENCRYPTION } as never);

async function post(fields: [string, string][], role = "owner") {
  const form = new FormData();
  for (const [name, value] of fields) form.append(name, value);
  const result = (await route.action({
    context: context(role),
    request: new Request("https://foxhoundapp.test/settings/integrations", {
      method: "POST",
      body: form,
    }),
    params: {},
  } as never)) as unknown as {
    data: { ok: boolean; secret?: string; error?: string; message?: string };
    init?: { status?: number };
  };
  return { status: result.init?.status ?? 200, ...result.data };
}
const load = (role = "owner") =>
  route.loader({
    context: context(role),
    request: new Request("https://foxhoundapp.test/settings/integrations"),
    params: {},
  } as never);
const add = (url: string, events = ["payment.failed"], role?: string) =>
  post(
    [
      ["_action", "add_webhook"],
      ["url", url],
      ...events.map((e) => ["events", e] as [string, string]),
    ],
    role,
  );

function render(loaderData: unknown, actionData?: object, search = "") {
  const Page = route.default as unknown as (props: {
    loaderData: unknown;
    actionData?: object;
  }) => ReactElement;
  const path = "/settings/integrations";
  const Stub = createRoutesStub([
    { path, Component: () => createElement(Page, { loaderData, actionData }) },
  ]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: [path + search] }));
}

describe("the owner", () => {
  it("adds a webhook, sees its secret once, and never its address's path again", async () => {
    const made = await add("https://hooks.example.com/in/secret-path");
    expect(made.ok).toBe(true);
    const data = await load();
    expect(JSON.stringify(data)).not.toContain(made.secret);
    expect(JSON.stringify(data)).not.toContain("secret-path");
    const html = render(data, {
      action: "add_webhook",
      ok: true,
      secret: made.secret,
    });
    expect(html.split(made.secret!).length - 1).toBe(1);
    expect(html).toContain("hooks.example.com");
    expect(html).toContain("Payment failed");
  });

  it("is told when the address or the events will not do", async () => {
    expect(await add("http://example.com")).toMatchObject({
      status: 400,
      ok: false,
    });
    expect(await add("https://example.com", [])).toMatchObject({
      status: 400,
      ok: false,
    });
    const data = await load();
    const html = render(data, { action: "add_webhook", ok: false, error: "Nope." }, "?new=webhook");
    expect(html).toContain("Nope.");
  });

  it("sends a test event, and is told what the other side said", async () => {
    await addTool(sqlite);
    const fetched = vi.fn(
      async (_url: string, _init: RequestInit) => new Response(null, { status: 200 }),
    );
    vi.stubGlobal("fetch", fetched);
    expect(
      await post([
        ["_action", "test"],
        ["id", "int_1"],
      ]),
    ).toMatchObject({ ok: true });
    expect(JSON.parse(String(fetched.mock.calls[0]![1].body))).toMatchObject({
      type: "test",
    });
    fetched.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect(
      await post([
        ["_action", "test"],
        ["id", "int_1"],
      ]),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("403"),
    });
  });

  it("cannot touch another account's connection", async () => {
    await addTool(sqlite, { accountId: "acct_2" });
    for (const intent of ["remove", "test", "enable"])
      expect(
        (
          await post([
            ["_action", intent],
            ["id", "int_1"],
          ])
        ).status,
      ).toBe(403);
    expect(sqlite.prepare("SELECT count(*) AS n FROM integrations").get()).toEqual({ n: 1 });
  });
});

it("a canceled account gets no key and no webhook, since neither would work", async () => {
  sqlite.prepare("UPDATE accounts SET cancelled_at = 1 WHERE id = 'acct_1'").run();
  const key = await post([
    ["_action", "create_key"],
    ["label", "Zendesk"],
  ]);
  expect(key).toMatchObject({ status: 409, ok: false });
  expect(key.secret).toBeUndefined();
  expect((await add("https://example.com")).status).toBe(409);
  expect(sqlite.prepare("SELECT count(*) AS n FROM api_keys").get()).toEqual({
    n: 0,
  });
});

it("a member who is not the owner reads and changes nothing", async () => {
  await addTool(sqlite);
  expect(await load("member")).toEqual({ owner: false });
  expect((await add("https://example.com", ["payment.failed"], "member")).status).toBe(403);
  expect(
    (
      await post(
        [
          ["_action", "create_key"],
          ["label", "x"],
        ],
        "member",
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await post(
        [
          ["_action", "remove"],
          ["id", "int_1"],
        ],
        "member",
      )
    ).status,
  ).toBe(403);
  expect(sqlite.prepare("SELECT count(*) AS n FROM integrations").get()).toEqual({ n: 1 });
  expect(render({ owner: false })).toContain("Only the account owner");
});
