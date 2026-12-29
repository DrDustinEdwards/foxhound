import { rateLimiterOf } from "~/lib/bindings.server";
import { clientIp, jsonResponse } from "@dustinedwards/site-runtime/http";
import {
  errorMessage,
  logEvent,
  OWASP_EVENTS,
  requestFields,
} from "@dustinedwards/site-runtime/log";
import { readCapped } from "@dustinedwards/site-runtime/body";
import { recordAudit } from "@dustinedwards/site-runtime/audit-log";
import { bearerToken } from "@dustinedwards/site-runtime/agent-keys";
import {
  checkRateLimit,
  mcpOriginRefusal,
  probeDoor,
  unauthorized as bearerChallenge,
} from "@dustinedwards/site-runtime/mcp-server";
import { getDb } from "~/db";
import { DEMO_ACCOUNT_ID_PREFIX } from "~/lib/constants";
import { RATE_LIMIT_MCP_ANON } from "~/lib/http/rate-limit-buckets";
import { MCP_TOKEN_PREFIX, MCP_TOKEN_SCOPE, verifyMcpToken } from "~/lib/auth/mcp-tokens";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import { mcpResource, MERCHANT_SCOPES } from "~/lib/oauth/metadata";

import {
  answersIn,
  recordToolCalls,
  startToolCalls,
  toolCallsIn,
  type StartedCall,
} from "./call-log.server";
import { EMPTY_REGISTRY, type McpToolRegistry } from "./registry";
import { MCP_SERVER, MCP_SERVER_INFO, serveMerchantMcp } from "./server";

// The merchant MCP endpoint's door: origin, bearer key, scope, demo refusal and rate limits, then the SDK
// (./server.ts). Stateless at /mcp, mounted at the Worker level. A key resolves to an ACCOUNT, never a user,
// which is what makes the HUMAN-FOREVER five enforceable (dispute_approvals.approved_by_user_id cannot be
// satisfied). The 401 is byte-stable across every failure, so it cannot confirm a guessed key was real and revoked.

const MCP_ERROR = { INVALID_REQUEST: -32600, INTERNAL_ERROR: -32603 } as const;

function mcpErrorBody(id: string | number | null, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

const MAX_BATCH = 20;

const AUDIT_SERVER = { name: MCP_SERVER_INFO.name, version: MCP_SERVER_INFO.version };

interface McpAuthContext {
  keyId: string;
  accountId: string;
  scopes: string[];
  clientId: string | null;
}

function tooMany(retryAfter: number): Response {
  return jsonResponse(mcpErrorBody(null, MCP_ERROR.INVALID_REQUEST, "Too many requests"), 429, {
    "Retry-After": String(retryAfter),
  });
}

function rpcErrorResponse(
  status: number,
  id: string | number | null,
  code: number,
  message: string,
): Response {
  return jsonResponse(mcpErrorBody(id, code, message), status);
}

function unauthorized(origin: string): Response {
  const challenge = bearerChallenge({
    resource: mcpResource(origin),
    scope: [MERCHANT_SCOPES.read],
  });
  return jsonResponse(mcpErrorBody(null, MCP_ERROR.INVALID_REQUEST, "Unauthorized"), 401, {
    "WWW-Authenticate": challenge.headers.get("www-authenticate") ?? "",
  });
}

/** The anon rate limit is spent only on failure (spending it always would cap a team behind one NAT). Known cost:
 *  a flood of well-formed random keys costs one D1 read each until the per-IP cap bites. */
async function authenticate(
  request: Request,
  env: Env,
): Promise<{ ok: true; auth: McpAuthContext } | { ok: false; response: Response }> {
  const ip = clientIp(request);
  const refuse = async (reason: string) => {
    // Fails closed: a limiter that cannot answer is a 429, never a free guess.
    const limit = await checkRateLimit(
      rateLimiterOf(env),
      `mcp-anon:${ip}`,
      RATE_LIMIT_MCP_ANON.max,
    );
    // Logged, never returned (the response stays byte-stable). Not warn: a refused connect is expected.
    logEvent(OWASP_EVENTS.signInFailure, { ...requestFields(request), door: "mcp", reason });
    if (!limit.allowed) {
      logEvent(
        OWASP_EVENTS.rateLimitExceeded,
        { ...requestFields(request), door: "mcp", bucket: "mcp-anon" },
        { level: "warn" },
      );
      return tooMany(limit.retryAfter);
    }
    return unauthorized(new URL(request.url).origin);
  };

  const token = bearerToken(request.headers.get("authorization"));
  if (!token) return { ok: false, response: await refuse("no bearer token") };
  if (!token.startsWith(MCP_TOKEN_PREFIX)) {
    return { ok: false, response: await refuse("wrong token prefix") };
  }

  const verified = await verifyMcpToken(getDb(env), token);
  if (!verified) return { ok: false, response: await refuse("unknown or revoked key") };

  // An `mcp_admin` key verifies with account_id null, which would hand account-scoped helpers a null account.
  if (verified.scope !== MCP_TOKEN_SCOPE.MERCHANT) {
    return { ok: false, response: await refuse("admin scope on the merchant endpoint") };
  }
  if (!verified.accountId) {
    return { ok: false, response: await refuse("merchant key with no account") };
  }

  // No demo key should exist; defense in depth.
  if (verified.accountId.startsWith(DEMO_ACCOUNT_ID_PREFIX)) {
    return { ok: false, response: await refuse("demo account key") };
  }

  return {
    ok: true,
    auth: {
      keyId: verified.keyId,
      accountId: verified.accountId,
      scopes: verified.scopes,
      clientId: verified.clientId,
    },
  };
}

export async function handleMcpRequest(
  request: Request,
  env: Env,
  registry: McpToolRegistry = EMPTY_REGISTRY,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/mcp") return null;

  if (request.method !== "POST") {
    return jsonResponse(
      mcpErrorBody(null, MCP_ERROR.INVALID_REQUEST, "The MCP endpoint accepts POST only"),
      405,
      { Allow: "POST" },
    );
  }

  // Origin first (MCP spec: DNS rebinding). Only a browser sends one, so only a present foreign one is refused.
  const foreign = mcpOriginRefusal(request);
  if (foreign) return foreign;

  // MCP_PROBE_KEY lets the daily live check connect and list the read tools and nothing else: no account, no D1,
  // no scope. Null (no key or no secret) falls through to the merchant keys.
  const probed = await probeDoor(request, env, {
    server: MCP_SERVER,
    limiter: rateLimiterOf(env),
    serve: (req, caller) => {
      const now = new Date();
      return serveMerchantMcp(
        req,
        registry,
        {
          env,
          db: getDb(env),
          accountId: "",
          now,
          trace: { apiKeyId: caller.principal, tool: "", now },
        },
        null,
      );
    },
  });
  if (probed) return probed;

  const authenticated = await authenticate(request, env);
  if (!authenticated.ok) return authenticated.response;

  // Keyed on the key id (not the IP or token hash, which is less safe in a Durable Object name), failing closed.
  const caller = {
    accountId: authenticated.auth.accountId,
    apiKeyId: authenticated.auth.keyId,
    clientId: authenticated.auth.clientId,
  };
  const limit = await checkRateLimit(rateLimiterOf(env), `mcp:${authenticated.auth.keyId}`);
  if (!limit.allowed) {
    logEvent(
      OWASP_EVENTS.rateLimitExceeded,
      { ...requestFields(request), door: "mcp", bucket: "mcp" },
      { level: "warn" },
    );
    await recordAudit(env, {
      callId: crypto.randomUUID(),
      phase: "rate-limited",
      caller: `agent:key_${caller.apiKeyId}`,
      server: AUDIT_SERVER,
      ...(caller.clientId ? { clientId: caller.clientId } : {}),
    });
    return tooMany(limit.retryAfter);
  }

  // Read before the SDK sees it, so the log holds every call. A non-JSON body holds none; the SDK answers it.
  const text = await readCapped(request, BODY_MAX_BYTES);
  if (text === null)
    return rpcErrorResponse(413, null, MCP_ERROR.INVALID_REQUEST, "Request body too large");
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: no calls to log.
  }
  // Refused before anything is logged: the rate limit counts requests, and each call writes to the log.
  if (Array.isArray(body) && body.length > MAX_BATCH) {
    return rpcErrorResponse(400, null, MCP_ERROR.INVALID_REQUEST, "Batch too large");
  }
  const calls = toolCallsIn(body);

  // `started` rows go BEFORE anything runs: no tool runs untraced.
  let started: StartedCall[] = [];
  try {
    started = await startToolCalls(env, AUDIT_SERVER, caller, calls);
  } catch (err) {
    logEvent(
      "sys_monitor_disabled",
      {
        ...requestFields(request),
        door: "mcp",
        reason: "tool-call log unavailable",
        detail: errorMessage(err),
      },
      { level: "error" },
    );
    return rpcErrorResponse(
      503,
      null,
      MCP_ERROR.INTERNAL_ERROR,
      "The call log is unavailable, so no tool was run. Try again shortly.",
    );
  }

  const now = new Date();
  const response = await serveMerchantMcp(
    new Request(request, { method: request.method, body: text }),
    registry,
    {
      env,
      db: getDb(env),
      accountId: authenticated.auth.accountId,
      now,
      trace: { apiKeyId: authenticated.auth.keyId, tool: "", now },
    },
    {
      token: "",
      clientId: authenticated.auth.clientId ?? authenticated.auth.keyId,
      scopes: authenticated.auth.scopes,
      resource: new URL(mcpResource(url.origin)),
    },
  );
  if (calls.length > 0) {
    const answer = await response.clone().text();
    // A step-up answers the HTTP request, not the call, so the challenge is logged as the call's error.
    const challenge = response.status === 403 ? response.headers.get("www-authenticate") : null;
    await recordToolCalls(
      env,
      AUDIT_SERVER,
      getDb(env),
      caller,
      calls,
      started,
      challenge
        ? calls.map((call) => ({
            id: call.id,
            error: { message: `Refused before running: ${challenge}` },
          }))
        : answersIn(answer, response.headers.get("content-type")),
      now,
    );
  }

  // An answer carrying a merchant's data must never be stored by an intermediary.
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
