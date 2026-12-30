import { describe, expect, it, vi } from "vitest";

import { mcpCalls } from "~/db/schema";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount } from "./helpers/seed";

// A sweep pages until a short page, so a table with more aged rows than one page still drains in one run.

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/constants")>()),
  RETENTION_SWEEP_LIMIT: 100,
  RETENTION_SWEEP_MAX_PASSES: 3,
}));

const { sweepMcpCalls } = await import("~/lib/cron/retention");

const AGED = new Date("2020-01-01T00:00:00.000Z");

async function seedAged(count: number) {
  const { sqlite, db } = createInMemoryDb();
  harness.db = db;
  addAccount(sqlite, { id: "acct_1" });
  const rows = Array.from({ length: count }, (_, i) => ({
    id: `mc_${i}`,
    accountId: "acct_1",
    apiKeyId: "key_1",
    tool: "foxhound_get_overview",
    outcome: "ok",
    createdAt: AGED,
  }));
  for (let i = 0; i < rows.length; i += 40) {
    await db.insert(mcpCalls).values(rows.slice(i, i + 40) as never);
  }
  return sqlite;
}

describe("a retention sweep", () => {
  it("takes every aged row when they fill more than one page", async () => {
    const sqlite = await seedAged(250);
    expect((await sweepMcpCalls({} as Env)).rowsProcessed).toBe(250);
    expect(sqlite.prepare("select count(*) as n from mcp_calls").get()).toEqual({ n: 0 });
  });

  it("stops at the pass cap, leaving the rest for the next run", async () => {
    const sqlite = await seedAged(350);
    expect((await sweepMcpCalls({} as Env)).rowsProcessed).toBe(300);
    expect(sqlite.prepare("select count(*) as n from mcp_calls").get()).toEqual({ n: 50 });
  });
});
