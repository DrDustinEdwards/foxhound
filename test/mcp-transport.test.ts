import { describe, expect, it, vi } from "vitest";

import { apiKeys } from "~/db/schema";
import { MCP_TOKEN_PREFIX, MCP_TOKEN_SCOPE } from "~/lib/auth/mcp-tokens";
import {
  DENIED_TOOL_FRAGMENTS,
  defineToolRegistry,
  isDeniedToolName,
  type McpTool,
} from "~/lib/mcp/registry";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { mcpEnv, mcpRequest, readMcp, type McpCallInit } from "./helpers/mcp-client";
import { addAccount } from "./helpers/seed";

// The transport, driven with one inert tool so every assertion is about the door and the protocol.

const harness = vi.hoisted(() => ({ db: null as unknown, limiter: null as unknown }));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { handleMcpRequest } = await import("~/lib/mcp/handler.server");
const { sha256Hex } = await import("@dustinedwards/site-runtime/encoding");

const ACCOUNT = "acct_alpha";
const DEMO_ACCOUNT = "demo_teamflow";
const NOW = new Date("2026-08-25T12:00:00.000Z");
const ORIGIN = "https://foxhoundapp.test";

async function seed() {
  const { db, sqlite } = createInMemoryDb();
  harness.db = db;
  for (const id of [ACCOUNT, DEMO_ACCOUNT]) addAccount(sqlite, { id });
  const mint = async (accountId: string | null, scope: string, token: string, revoked = false) => {
    await db.insert(apiKeys).values({
      id: `key_${token}`,
      accountId,
      keyHash: await sha256Hex(token),
      label: "test",
      scope,
      createdAt: NOW,
      revokedAt: revoked ? NOW : null,
    });
  };
  const good = `${MCP_TOKEN_PREFIX}good`;
  const revoked = `${MCP_TOKEN_PREFIX}revoked`;
  const admin = `${MCP_TOKEN_PREFIX}admin`;
  const demo = `${MCP_TOKEN_PREFIX}demo`;
  const adminWithAccount = `${MCP_TOKEN_PREFIX}adminacct`;
  await mint(ACCOUNT, MCP_TOKEN_SCOPE.MERCHANT, good);
  await mint(ACCOUNT, MCP_TOKEN_SCOPE.MERCHANT, revoked, true);
  await mint(null, MCP_TOKEN_SCOPE.ADMIN, admin);
  // An admin key with an account id, which issueMcpToken cannot produce: the only fixture that isolates
  // the scope check, since a normal admin key is already refused for having no account.
  await mint(ACCOUNT, MCP_TOKEN_SCOPE.ADMIN, adminWithAccount);
  await mint(DEMO_ACCOUNT, MCP_TOKEN_SCOPE.MERCHANT, demo);
  return { db, good, revoked, admin, adminWithAccount, demo };
}

interface CallOptions extends McpCallInit {
  allowed?: boolean;
}

async function call(opts: CallOptions = {}) {
  const res = (await handleMcpRequest(
    mcpRequest(opts),
    mcpEnv({}, opts.allowed ?? true),
    PROBE,
  )) as Response;
  return readMcp(res);
}

function tool(name: string): McpTool {
  return {
    name,
    title: "t",
    description: "d",
    inputSchema: { type: "object", additionalProperties: false },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    scope: "read",
    execute: async () => ({}),
  };
}

/** One tool, so the SDK advertises a tools capability and there is a tools/list to answer. */
const PROBE = defineToolRegistry([tool("foxhound_get_probe")]);
const PROBE_NAMES = ["foxhound_get_probe"];

describe("the endpoint's shape", () => {
  it("GET and DELETE get 405 before anything else runs", async () => {
    await seed();
    for (const httpMethod of ["GET", "DELETE", "PUT"]) {
      const { status, res } = await call({ httpMethod, token: null });
      expect(status, `${httpMethod} was not refused`).toBe(405);
      expect(res.headers.get("Allow")).toBe("POST");
    }
  });

  it("a PRESENT foreign Origin is 403, an ABSENT one is fine", async () => {
    const { good } = await seed();
    // site-runtime's refusal (mcpOriginRefusal), plain text, never cached.
    const foreign = (await handleMcpRequest(
      mcpRequest({ token: good, headers: { Origin: "https://evil.test" } }),
      mcpEnv(),
      PROBE,
    )) as Response;
    expect(foreign.status).toBe(403);
    expect(foreign.headers.get("Cache-Control")).toContain("no-store");
    const sameOrigin = await call({ token: good, headers: { Origin: ORIGIN } });
    expect(sameOrigin.status).toBe(200);
    const absent = await call({ token: good });
    expect(absent.status).toBe(200);
  });
});

describe("both eras on one route, through the SDK", () => {
  it("MODERN: tools/list is a plain JSON body carrying a private cache hint, and /mcp is never publicly cacheable", async () => {
    const { good } = await seed();
    const { status, res, json } = await call({ token: good, era: "modern", method: "tools/list" });
    expect(status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const result = (json as { result: { tools: unknown[]; cacheScope: string; ttlMs: number } })
      .result;
    expect((result.tools as { name: string }[]).map((t) => t.name)).toEqual(PROBE_NAMES);
    // Claude's directory flags a tool whose annotations carry no title.
    expect(result.tools[0]).toMatchObject({ title: "t", annotations: { title: "t" } });
    expect(result.cacheScope).toBe("private");
    expect(result.ttlMs).toBeGreaterThan(0);
    // The handler sets it on every response itself, whatever the SDK set.
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const refused = await call({ token: null });
    expect(refused.res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("the list-only test key's tools/call is a 200 refusal in words, not the 403 step-up", async () => {
    // The SDK conformance check calls a listed tool with this key and wants the call accepted.
    await seed();
    const probeKey = "p".repeat(43);
    const request = mcpRequest({
      token: probeKey,
      era: "modern",
      method: "tools/call",
      params: { name: "foxhound_get_probe", arguments: {} },
    });
    const { status, json } = await readMcp(
      (await handleMcpRequest(
        request,
        { ...mcpEnv(), MCP_PROBE_KEY: probeKey } as Env,
        PROBE,
      )) as Response,
    );
    expect(status).toBe(200);
    const result = (json as { result: { isError: boolean; content: { text: string }[] } }).result;
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("list-only test key");
  });
});

describe("the 401 is byte-stable across every failure", () => {
  it("missing, malformed, unknown, revoked, admin and demo keys are indistinguishable", async () => {
    // A body that varied would tell an attacker which guess was once a real key.
    const { revoked, admin, adminWithAccount, demo } = await seed();

    const cases: (string | null)[] = [
      null, // no Authorization header at all
      "not-a-bearer", // wrong prefix
      `${MCP_TOKEN_PREFIX}nonexistent`, // right prefix, unknown
      revoked, // real key, revoked
      admin, // admin scope, null account
      adminWithAccount, // admin scope WITH an account: isolates the scope check
      demo, // real merchant key on a demo account
    ];

    const seen = new Set<string>();
    for (const token of cases) {
      const { status, res } = await call({ token });
      expect(status, `token ${token} did not 401`).toBe(401);
      // The 401 names the protected-resource document an MCP client follows to the OAuth
      // provider, still one value for every failure.
      expect(res.headers.get("WWW-Authenticate")).toBe(
        `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp", scope="merchant.read"`,
      );
      seen.add(await res.clone().text());
    }
    expect(seen.size).toBe(1);
    expect([...seen][0]).toContain("Unauthorized");
  });
});

describe("the registry can never hold a denied or unprefixed name", () => {
  it("the denylist throws at construction, for every HUMAN-FOREVER fragment", () => {
    // Parameterized over the shipped constant, so a fragment added later is covered.
    expect(DENIED_TOOL_FRAGMENTS.length).toBeGreaterThan(10);
    for (const fragment of DENIED_TOOL_FRAGMENTS) {
      expect(isDeniedToolName(fragment), `${fragment} not denied`).toBe(true);
      expect(() => defineToolRegistry([tool(fragment)])).toThrow(/HUMAN-FOREVER/);
      // And as a substring of an otherwise well-formed name, the real risk.
      expect(() => defineToolRegistry([tool(`foxhound_${fragment}_now`)])).toThrow(/HUMAN-FOREVER/);
    }
  });

  it("a name off the foxhound_{action}_{resource} pattern, or a duplicate, throws", () => {
    for (const name of [
      "get_overview",
      "foxhound_overview",
      "Foxhound_get_overview",
      "foxhound_get-overview",
    ]) {
      expect(() => defineToolRegistry([tool(name)]), name).toThrow(
        /foxhound_\{action\}_\{resource\}/,
      );
    }
    expect(() => defineToolRegistry([tool("foxhound_get_dup"), tool("foxhound_get_dup")])).toThrow(
      /registered twice/,
    );
  });
});

describe("the posture", () => {
  it("the anonymous and authenticated rate-limit buckets each refuse with 429", async () => {
    const { good } = await seed();
    const anon = await call({ token: null, allowed: false });
    expect(anon.status).toBe(429);
    const authed = await call({ token: good, allowed: false });
    expect(authed.status).toBe(429);
  });
});
