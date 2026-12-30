import { describe, expect, it, vi } from "vitest";

import { defineToolRegistry, ToolInputError, type McpTool } from "~/lib/mcp/registry";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { mintMerchantKey, mcpEnv, mcpRequest, readMcp, toolOutput } from "./helpers/mcp-client";
import { addAccount } from "./helpers/seed";

// A tool's error text is masked like its result: a ToolInputError goes out with emails masked; any
// other failure's message stays on the server and the agent is told to retry.

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { handleMcpRequest } = await import("~/lib/mcp/handler.server");

const MINE = "acct_mine";
const NOW = new Date("2026-10-10T12:00:00.000Z");
const NAME = "Ottoline Brackenbury";
const EMAIL = "ottoline.brackenbury@example.test";

function throwing(name: string, error: () => Error): McpTool {
  return {
    name,
    title: "t",
    description: "d",
    inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    scope: "read",
    execute: async () => {
      throw error();
    },
  };
}

const REGISTRY = defineToolRegistry([
  throwing(
    "foxhound_get_crash",
    () => new Error(`SQLITE_CONSTRAINT: customer_name='${NAME}' email='${EMAIL}'`),
  ),
  throwing(
    "foxhound_get_refusal",
    () => new ToolInputError(`No customer ${EMAIL} on this account.`),
  ),
]);

async function seed() {
  const { db, sqlite } = createInMemoryDb();
  harness.db = db;
  addAccount(sqlite, { id: MINE });
  const token = await mintMerchantKey(db, MINE, NOW);
  return token;
}

async function call(token: string, name: string) {
  const res = (await handleMcpRequest(
    mcpRequest({ token, method: "tools/call", params: { name, arguments: {} } }),
    mcpEnv(),
    REGISTRY,
  )) as Response;
  return readMcp(res);
}

describe("tool errors are masked before they reach the agent", () => {
  it("an unexpected failure's message never leaves the server: no name, no email, a retry sentence", async () => {
    const token = await seed();
    const debug = vi.spyOn(console, "error").mockImplementation(() => {});
    const answer = await call(token, "foxhound_get_crash");
    const { isError, data } = toolOutput(answer);
    expect(isError).toBe(true);
    expect(answer.text).not.toContain("Ottoline");
    expect(answer.text).not.toContain(EMAIL);
    expect(answer.text).not.toContain("SQLITE");
    expect(String(data.error)).toMatch(/try again/i);
    // The real message is not lost: it goes to the server log.
    expect(debug.mock.calls.flat().join(" ")).toContain("SQLITE_CONSTRAINT");
    debug.mockRestore();
  });

  it("a refusal keeps its sentence, with any email address in it masked", async () => {
    const answer = await call(await seed(), "foxhound_get_refusal");
    expect(toolOutput(answer).data.error).toBe("No customer o***@example.test on this account.");
    // Checked against the outputSchema by some clients, which would hide the sentence behind a schema error.
    expect(answer.json).not.toHaveProperty("result.structuredContent");
  });
});
