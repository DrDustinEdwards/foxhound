import { describe, expect, it } from "vitest";

import { apiKeys, type Db } from "~/db";
import { MCP_TOKEN_PREFIX, verifyMcpToken } from "~/lib/auth/mcp-tokens";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { mintMerchantKey } from "./helpers/mcp-client";
import { addAccount } from "./helpers/seed";

// The prefix check runs before any DB access.

describe("verifyMcpToken", () => {
  it("rejects tokens without the MCP prefix before any DB access", async () => {
    // Db is never touched on the prefix short-circuit; a throwing stub proves it.
    const throwingDb = {
      select() {
        throw new Error("DB should not be queried for a non-MCP token");
      },
    } as unknown as Db;
    expect(await verifyMcpToken(throwingDb, "not-a-token")).toBeNull();
    expect(await verifyMcpToken(throwingDb, `${MCP_TOKEN_PREFIX}`.slice(0, 3))).toBeNull();
  });

  it("writes last used at most once a minute", async () => {
    const { sqlite, db } = createInMemoryDb();
    addAccount(sqlite, { id: "acct_a" });
    const token = await mintMerchantKey(db as never, "acct_a", new Date());
    const lastUsed = async () => (await db.select().from(apiKeys))[0].lastUsedAt?.getTime();
    const set = (at: number) => db.update(apiKeys).set({ lastUsedAt: new Date(at) });

    const recent = Date.now() - 30_000;
    await set(recent);
    expect(await verifyMcpToken(db as never, token)).not.toBeNull();
    expect(await lastUsed()).toBe(recent);

    const old = Date.now() - 90_000;
    await set(old);
    await verifyMcpToken(db as never, token);
    expect(await lastUsed()).toBeGreaterThan(old);
  });
});
