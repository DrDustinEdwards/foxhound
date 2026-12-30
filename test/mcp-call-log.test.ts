import { describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { mintMerchantKey, mcpEnv, mcpRequest, readMcp, confirmedCall } from "./helpers/mcp-client";
import { addAccount, addConnection } from "./helpers/seed";

// An append-only log of every tool call, written at the door from the request and the response, so
// refused, schema-rejected and unknown-tool calls leave a row too. Append-only is a database fact
// (triggers abort UPDATE and DELETE). The Slack webhook URL is stored as "[redacted]", an email in
// a stored error is masked, and a result is kept as outcome and error text, never the data read.

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { handleMcpRequest } = await import("~/lib/mcp/handler.server");
const { MERCHANT_TOOLS } = await import("~/lib/mcp/tools.server");

const MINE = "acct_mine";
const NOW = new Date("2026-10-10T12:00:00.000Z");

/** The rows sent to TOOL_CALL_LOG, site-runtime's ToolCallLog beside mcp_calls. */
const auditRows: Record<string, unknown>[] = [];

function env(): Env {
  return mcpEnv({
    ENCRYPTION_KEY: "ab".repeat(32),
    TOOL_CALL_LOG: {
      idFromName: () => "tool-calls",
      get: () => ({
        fetch: async (_url: string, init: RequestInit) => {
          auditRows.push(JSON.parse(String(init.body)));
          return new Response(null, { status: 204 });
        },
      }),
    },
  });
}

async function seed() {
  const { db, sqlite } = createInMemoryDb();
  harness.db = db;
  addAccount(sqlite, { id: MINE, name: MINE, createdAt: NOW, currency: "usd" });
  const token = await mintMerchantKey(db, MINE, NOW);
  addConnection(sqlite, { id: `sc_${MINE}`, accountId: MINE });
  return { sqlite, token };
}

async function callTool(token: string | null, name: string, args: unknown) {
  const res = await confirmedCall(
    (a) =>
      handleMcpRequest(
        mcpRequest({ token, method: "tools/call", params: { name, arguments: a } }),
        env(),
        MERCHANT_TOOLS,
      ),
    args as Record<string, unknown>,
  );
  return readMcp(res);
}

interface LogRow {
  account_id: string;
  api_key_id: string;
  tool: string;
  arguments: string;
  outcome: string;
  error: string | null;
  created_at: number;
}

function logRows(sqlite: ReturnType<typeof createInMemoryDb>["sqlite"]): LogRow[] {
  return sqlite.prepare("SELECT * FROM mcp_calls ORDER BY rowid").all() as LogRow[];
}

describe("every tool call leaves one row", () => {
  it("an oversized batch is refused before anything is logged", async () => {
    const { sqlite, token } = await seed();
    const call = { jsonrpc: "2.0", method: "tools/call", params: { name: "x" } };
    const request = new Request(mcpRequest({ token, method: "tools/list", params: {} }), {
      method: "POST",
      body: JSON.stringify(Array.from({ length: 21 }, (_, id) => ({ ...call, id }))),
    });
    const res = await handleMcpRequest(request, env(), MERCHANT_TOOLS);
    expect(res?.status).toBe(400);
    expect(logRows(sqlite)).toEqual([]);
  });

  it("a refused call, a schema-rejected call and an unknown tool are each logged; tools/list and an unauthenticated call are not", async () => {
    const { sqlite, token } = await seed();

    await callTool(token, "foxhound_get_payment", { payment_id: "fp_nope" });
    await callTool(token, "foxhound_manage_alerts", { action: "explode" });
    await callTool(token, "foxhound_refund_everything", {});
    expect(logRows(sqlite).map((r) => [r.tool, r.outcome])).toEqual([
      ["foxhound_get_payment", "tool_error"],
      ["foxhound_manage_alerts", "tool_error"],
      ["foxhound_refund_everything", "protocol_error"],
    ]);
    // The sentence out of the refusal's JSON, and the SDK's own plain-text refusal as it stands.
    expect(logRows(sqlite)[0].error).toBe(
      "No failed payment fp_nope on this account. Take an id from foxhound_list_payments.",
    );
    expect(logRows(sqlite)[1].error).toMatch(/^Input validation error/);

    await handleMcpRequest(mcpRequest({ token, method: "tools/list" }), env(), MERCHANT_TOOLS);
    const refused = await callTool(null, "foxhound_get_overview", {});
    expect(refused.status).toBe(401);
    expect(logRows(sqlite)).toHaveLength(3);
  });
});

describe("what the log never keeps", () => {
  it("a Slack webhook URL, a brand voice sample or a customer's address is stored as [redacted]", async () => {
    const { sqlite, token } = await seed();
    auditRows.length = 0;
    const url = "https://hooks.slack.com/services/T0LOG/B0LOG/logPangolinSecret";
    await callTool(token, "foxhound_update_settings", {
      notifications: { slack_webhook_url: url },
    });
    await callTool(token, "foxhound_update_settings", {
      brand_voice: { connection_id: `sc_${MINE}`, samples: ["Hi Zebulon Quicksilver, thanks."] },
    });
    await callTool(token, "foxhound_get_customer", { email: "quicksilver@example.test" });
    const rows = logRows(sqlite);
    expect(rows[0].outcome).toBe("tool_error");
    expect(JSON.parse(rows[0].arguments)).toEqual({
      notifications: { slack_webhook_url: "[redacted]" },
    });
    expect(JSON.parse(rows.at(-2)!.arguments).confirm).toBe("[redacted]");
    expect(JSON.parse(rows.at(-1)!.arguments)).toEqual({ email: "[redacted]" });
    for (const kept of [JSON.stringify(rows), JSON.stringify(auditRows)]) {
      expect(kept).not.toContain("logPangolinSecret");
      expect(kept).not.toContain("Zebulon");
      expect(kept).not.toContain("quicksilver@");
    }
  });

  it("an email address inside a stored error is masked", async () => {
    const { sqlite, token } = await seed();
    await callTool(token, "foxhound_get_customer", {
      stripe_customer_id: "wanda.lowell@example.test",
    });
    const [row] = logRows(sqlite);
    expect(row.outcome).toBe("tool_error");
    expect(JSON.stringify(row)).not.toContain("wanda.lowell@example.test");
    expect(row.error).toContain("w***@example.test");
  });

  it("an address sent as an argument's name or as the tool's name is masked in both logs", async () => {
    const { sqlite, token } = await seed();
    auditRows.length = 0;
    await callTool(token, "foxhound_get_customer", { "wanda.lowell@example.test": "x" });
    await callTool(token, "wanda.lowell@localhost", {});
    const rows = logRows(sqlite);
    expect(rows).toHaveLength(2);
    expect(rows[1].tool).toBe("w***@localhost");
    for (const kept of [JSON.stringify(rows), JSON.stringify(auditRows)])
      expect(kept).not.toContain("wanda.lowell");
  });
});

describe("a call that cannot be logged is not run", () => {
  it("when the started row cannot be written the request is refused and the setting is untouched", async () => {
    const { sqlite, token } = await seed();
    const flags = () =>
      sqlite
        .prepare(
          "SELECT winback_notifications_enabled AS w, expiring_card_notifications_enabled AS e FROM accounts WHERE id = ?",
        )
        .get(MINE) as { w: number; e: number };
    const before = flags();
    // Both start unset (on by default); a write that slipped through would set them to 0 and fail below.
    expect(before).toEqual({ w: null, e: null });
    const broken = {
      ...env(),
      TOOL_CALL_LOG: {
        idFromName: () => "tool-calls",
        get: () => ({ fetch: async () => new Response(null, { status: 500 }) }),
      },
    } as unknown as Env;
    const res = (await handleMcpRequest(
      mcpRequest({
        token,
        method: "tools/call",
        params: {
          name: "foxhound_update_settings",
          arguments: {
            features: {
              winback_notifications_enabled: false,
              expiring_card_notifications_enabled: false,
            },
          },
        },
      }),
      broken,
      MERCHANT_TOOLS,
    )) as Response;
    expect(res.status).toBe(503);
    expect(logRows(sqlite)).toEqual([]);
    expect(flags()).toEqual(before);
  });
});

describe("append-only in the database itself", () => {
  it("UPDATE and DELETE on mcp_calls are aborted by the schema", async () => {
    const { sqlite, token } = await seed();
    await callTool(token, "foxhound_get_overview", {});
    expect(logRows(sqlite)).toHaveLength(1);
    expect(() => sqlite.prepare("UPDATE mcp_calls SET tool = 'rewritten'").run()).toThrow(
      /append-only/,
    );
    expect(() => sqlite.prepare("DELETE FROM mcp_calls").run()).toThrow(/append-only/);
    // Both refusals left the row as it was, so the triggers are the guard.
    expect(logRows(sqlite).map((r) => r.tool)).toEqual(["foxhound_get_overview"]);
  });

  it("a row can be deleted after 90 days, or at once when its account has been deleted", async () => {
    const { sqlite, token } = await seed();
    await callTool(token, "foxhound_get_overview", {});
    const [{ account_id: account }] = logRows(sqlite);
    const insert = sqlite.prepare(
      "INSERT INTO mcp_calls (id, account_id, api_key_id, tool, outcome, created_at) VALUES (?, ?, 'k', ?, 'ok', ?)",
    );
    insert.run("old", account, "old", Date.now() - 91 * 86_400_000);
    insert.run("young", account, "young", Date.now() - 89 * 86_400_000);
    expect(() => sqlite.prepare("DELETE FROM mcp_calls WHERE id = 'young'").run()).toThrow(
      /append-only for 90 days/,
    );
    sqlite.prepare("DELETE FROM mcp_calls WHERE id = 'old'").run();
    expect(logRows(sqlite)).toHaveLength(2);

    sqlite.prepare("UPDATE accounts SET deleted_at = ? WHERE id = ?").run(Date.now(), account);
    sqlite.prepare("DELETE FROM mcp_calls WHERE account_id = ?").run(account);
    expect(logRows(sqlite)).toEqual([]);
  });
});
