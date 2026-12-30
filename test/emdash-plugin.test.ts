import type Database from "better-sqlite3";
import { beforeEach, expect, it, vi } from "vitest";

import { disputes } from "~/db/schema";

import plugin from "../integrations/emdash/src/plugin";
import { createInMemoryDb } from "./helpers/inmemory-db";
import { ENCRYPTION } from "./helpers/integrations";
import { makeRateLimiterNamespace } from "./helpers/rate-limiter";
import { addAccount, addFailedPayment } from "./helpers/seed";

// The EmDash plugin's own code against the real /api/v1, with the settings and fetch EmDash hands a plugin.

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { integrationApiReply } = await import("~/lib/integrations/api.server");
const { createIntegrationKey } = await import("~/lib/integrations/keys.server");

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];
let settings: Map<string, string>;
let answer: (request: Request) => Promise<Response>;

const ctx = {
  settings: {
    get: async (key: string) => settings.get(key) ?? null,
    set: async (key: string, value: string) => void settings.set(key, value),
    delete: async (key: string) => settings.delete(key),
  },
  http: { fetch: (url: string, init: RequestInit) => answer(new Request(url, init)) },
};

const show = async (input: object) =>
  JSON.stringify(await plugin.routes.admin.handler({ input }, ctx));
const PAGE = { type: "page_load", page: "/payments" };
const WIDGET = { type: "page_load", page: "widget:payments" };
const connect = (key: string) =>
  show({ type: "form_submit", action_id: "connect", values: { key } });

beforeEach(() => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  settings = new Map();
  const env = { ...ENCRYPTION, RATE_LIMITER: makeRateLimiterNamespace() } as unknown as Env;
  answer = (request) => integrationApiReply(request, env, new URL(request.url));
  addAccount(sqlite);
  addAccount(sqlite, { id: "acct_2" });
  addFailedPayment(sqlite, { id: "fp_1", customerName: "Hannah Cole", detectedAt: new Date() });
  addFailedPayment(sqlite, {
    id: "fp_2",
    accountId: "acct_2",
    customerName: "Someone Else",
    detectedAt: new Date(),
  });
});

it("asks for a key, keeps only one Foxhound knows, and then shows that account's payments", async () => {
  expect(await show(PAGE)).toContain("Foxhound key");
  expect(await show(WIDGET)).toContain("Foxhound is not connected");
  expect(await connect("fox_api_wrong")).toContain("does not know this key");
  expect(settings.size).toBe(0);

  const connected = await connect(` ${await createIntegrationKey(db, "acct_1", "EmDash")} `);
  expect(connected).toContain("Hannah Cole");
  expect(connected).not.toContain("Someone Else");
  expect(await show(WIDGET)).toContain("Hannah Cole");

  sqlite.prepare("UPDATE api_keys SET revoked_at = 1").run();
  expect(await show(PAGE)).toContain("does not know this key");
  expect(await show({ type: "block_action", action_id: "disconnect" })).toContain("Foxhound key");
  expect(settings.size).toBe(0);
});

it("shows a dispute with the day to respond by", async () => {
  await connect(await createIntegrationKey(db, "acct_1", "EmDash"));
  await db.insert(disputes).values({
    accountId: "acct_1",
    stripeDisputeId: "du_1",
    stripeChargeId: "ch_1",
    status: "needs_response",
    reason: "fraudulent",
    amountCents: 12900,
    currency: "usd",
    state: "pending_review",
    createdAt: new Date(),
    evidenceDeadline: new Date("2027-01-09T00:00:00Z"),
  });
  const page = await show(PAGE);
  expect(page).toContain("$129.00");
  expect(page).toContain("Respond by Jan 9, 2027");
});

it("says so when Foxhound does not answer, and keeps the key", async () => {
  await connect(await createIntegrationKey(db, "acct_1", "EmDash"));
  answer = async () => new Response("", { status: 503 });
  expect(await show(PAGE)).toContain("Foxhound did not answer");
  expect(settings.size).toBe(1);
});
