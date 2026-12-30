import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { ENCRYPTION } from "./helpers/integrations";
import { makeRateLimiterNamespace } from "./helpers/rate-limiter";
import { addAccount, addFailedPayment } from "./helpers/seed";

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { integrationApiReply } = await import("~/lib/integrations/api.server");
const { createIntegrationKey } = await import("~/lib/integrations/keys.server");
const { openConfig, revokeIntegrationKey } = await import("~/lib/integrations/store.server");
const { issueMcpToken, MCP_TOKEN_SCOPE, verifyMcpToken } = await import("~/lib/auth/mcp-tokens");

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];
let env: Env;
let key: string;

beforeEach(async () => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  env = { ...ENCRYPTION, RATE_LIMITER: makeRateLimiterNamespace() } as unknown as Env;
  addAccount(sqlite, { id: "acct_1", name: "Acme" });
  addAccount(sqlite, { id: "acct_2", name: "Other" });
  key = await createIntegrationKey(db, "acct_1", "Zapier");
});

interface Answer {
  id?: string;
  secret?: string;
  payments?: { url: string }[];
  events?: { data: { id: string } }[];
}

async function call(
  method: string,
  path: string,
  { as = key, body }: { as?: string; body?: unknown } = {},
) {
  const url = new URL(`https://foxhoundapp.test/api/v1/${path}`);
  const response = await integrationApiReply(
    new Request(url, {
      method,
      headers: { Authorization: `Bearer ${as}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    url,
  );
  return { status: response.status, body: (await response.json()) as Answer };
}

describe("the key", () => {
  it("opens its own account; an agent's key, a revoked one and a closed account's do not", async () => {
    expect(await call("GET", "account")).toEqual({
      status: 200,
      body: { id: "acct_1", name: "Acme" },
    });
    const { token } = await issueMcpToken(db, {
      accountId: "acct_1",
      scope: MCP_TOKEN_SCOPE.MERCHANT,
    });
    for (const as of [token, "fox_api_guess", ""]) {
      expect((await call("GET", "account", { as })).status).toBe(401);
    }
    sqlite.exec("UPDATE accounts SET cancelled_at = 1 WHERE id = 'acct_1'");
    expect((await call("GET", "account")).status).toBe(401);
  });

  it("does not open the agents' endpoint", async () => {
    expect(await verifyMcpToken(db, key)).toBeNull();
  });

  it("guesses run out", async () => {
    const codes = [];
    for (let i = 0; i < 22; i += 1) codes.push((await call("GET", "account", { as: "no" })).status);
    expect(codes.at(0)).toBe(401);
    expect(codes.at(-1)).toBe(429);
  });
});

describe("webhooks", () => {
  const hook = {
    url: "https://hooks.zapier.com/hooks/standard/1/a/",
    events: ["dispute.opened", "nope"],
  };

  it("are added with a secret and removed by the key that made them, and end when it is revoked", async () => {
    const made = await call("POST", "webhooks", { body: hook });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ url: hook.url, events: ["dispute.opened"] });
    const row = sqlite.prepare("SELECT * FROM integrations").get() as Record<string, string>;
    expect(JSON.stringify(row)).not.toContain("hooks/standard");
    expect(await openConfig(env, row.sealed_config!)).toEqual({
      url: hook.url,
      secret: made.body.secret,
    });

    const [other, theirs] = [
      await createIntegrationKey(db, "acct_1", "Other key"),
      await createIntegrationKey(db, "acct_2", "Other account"),
    ];
    for (const as of [other, theirs])
      expect((await call("DELETE", `webhooks/${made.body.id}`, { as })).status).toBe(404);
    expect((await call("DELETE", `webhooks/${made.body.id}`)).status).toBe(200);
    expect(sqlite.prepare("SELECT count(*) AS n FROM integrations").get()).toEqual({ n: 0 });

    await call("POST", "webhooks", { body: hook });
    const keyId = (
      sqlite.prepare("SELECT id FROM api_keys WHERE label = 'Zapier'").get() as { id: string }
    ).id;
    expect(await revokeIntegrationKey(db, "acct_2", keyId)).toBe(false);
    expect(await revokeIntegrationKey(db, "acct_1", keyId)).toBe(true);
    expect(sqlite.prepare("SELECT count(*) AS n FROM integrations").get()).toEqual({ n: 0 });
    expect((await call("GET", "account")).status).toBe(401);
  });

  it("do not outlive a key revoked while one is being added, or a revoke that is asked twice", async () => {
    // The trigger stands in for the owner pressing Revoke between the key check and the insert.
    sqlite.exec(
      "CREATE TRIGGER revoked_meanwhile AFTER INSERT ON integrations BEGIN UPDATE api_keys SET revoked_at = 1 WHERE id = NEW.api_key_id; END",
    );
    expect((await call("POST", "webhooks", { body: hook })).status).toBe(401);
    expect(sqlite.prepare("SELECT count(*) AS n FROM integrations").get()).toEqual({ n: 0 });
    sqlite.exec("DROP TRIGGER revoked_meanwhile");

    const { id } = sqlite.prepare("SELECT id FROM api_keys WHERE label = 'Zapier'").get() as {
      id: string;
    };
    sqlite
      .prepare(
        "INSERT INTO integrations (id, account_id, kind, label, sealed_config, api_key_id, created_at) VALUES ('left', 'acct_1', 'webhook', 'x', 'x', ?, 1)",
      )
      .run(id);
    sqlite.exec(
      "INSERT INTO account_events (id, account_id, type, subject_id, occurred_at) VALUES ('ev', 'acct_1', 'test', 's', 1); INSERT INTO event_deliveries (id, account_id, event_id, integration_id) VALUES ('del', 'acct_1', 'ev', 'left')",
    );
    expect(await revokeIntegrationKey(db, "acct_1", id)).toBe(true);
    for (const table of ["integrations", "event_deliveries"])
      expect(sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
  });

  it("need a public address and a known event", async () => {
    expect(
      (await call("POST", "webhooks", { body: { ...hook, url: "https://10.0.0.1/" } })).status,
    ).toBe(400);
    expect((await call("POST", "webhooks", { body: { ...hook, events: ["nope"] } })).status).toBe(
      400,
    );
  });
});

describe("reads", () => {
  it("find a customer by email, in any case, in this account only", async () => {
    addFailedPayment(sqlite, {
      id: "fp_1",
      customerEmail: "Buyer+1@Example.test",
      detectedAt: new Date(),
    });
    addFailedPayment(sqlite, { id: "fp_2", accountId: "acct_2", detectedAt: new Date() });
    const { body } = await call("GET", "customers?email=buyer%2B1%40example.test");
    // As a helpdesk that does not encode the address sends it.
    expect((await call("GET", "customers?email=buyer+1@example.test")).body).toEqual(body);
    expect(body.payments).toHaveLength(1);
    expect(body.payments![0]).toMatchObject({ id: "fp_1", amountCents: 5000 });
    expect(body.payments![0]!.url).toMatch(/^https:\/\/.+\/open\?account=acct_1/);
    expect(body).toMatchObject({ disputes: [], expiringCard: null });
    expect((await call("GET", "customers")).status).toBe(400);
  });

  it("recent events have the shape a webhook sends", async () => {
    addFailedPayment(sqlite, { id: "fp_1", detectedAt: new Date() });
    const { body } = await call("GET", "events/payment.failed/recent");
    expect(body.events).toHaveLength(1);
    expect(body.events![0]!).toMatchObject({ type: "payment.failed", data: { id: "fp_1" } });
    expect(Object.keys(body.events![0]!).sort()).toEqual(["data", "id", "timestamp", "type"]);
    expect((await call("GET", "events/nope/recent")).status).toBe(404);
  });

  it("recent events are the three newest, or as many as asked up to 20", async () => {
    for (const day of [1, 2, 3, 4])
      addFailedPayment(sqlite, { id: `fp_${day}`, detectedAt: new Date(2026, 0, day) });
    const ids = async (query: string) =>
      (await call("GET", `events/payment.failed/recent${query}`)).body.events!.map(
        ({ data }) => data.id,
      );
    expect(await ids("")).toEqual(["fp_4", "fp_3", "fp_2"]);
    expect(await ids("?limit=4")).toEqual(["fp_4", "fp_3", "fp_2", "fp_1"]);
    for (const limit of ["0", "21", "x"])
      expect((await call("GET", `events/payment.failed/recent?limit=${limit}`)).status).toBe(400);
  });

  it.each([
    ["POST", "account"],
    ["GET", "webhooks"],
    ["DELETE", "webhooks"],
    ["GET", "events/payment.failed/recent/x"],
    ["GET", "nothing"],
  ])("%s %s is not found", async (method, path) =>
    expect((await call(method, path, method === "POST" ? { body: {} } : {})).status).toBe(404),
  );
});

describe("a Plain customer card", () => {
  const ask = (email: string) =>
    call("POST", "cards/plain", { body: { cardKeys: ["a", "b"], customer: { email } } });

  it("answers every key, and with nothing to show for a stranger", async () => {
    addFailedPayment(sqlite, { customerEmail: "ada@example.com", amountCents: 2400 });
    const known = JSON.stringify((await ask("ada@example.com")).body);
    expect(known).toContain("$24.00 failed payment");
    expect(known).toContain("linkButtonUrl");
    expect((await ask("new@example.com")).body).toEqual({
      cards: [
        { key: "a", components: null },
        { key: "b", components: null },
      ],
    });
    expect((await call("POST", "cards/plain", { body: {} })).status).toBe(400);
  });
});
