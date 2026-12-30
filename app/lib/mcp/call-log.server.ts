import {
  appendAudit,
  correlationId,
  loggedArgs,
  recordAudit,
} from "@dustinedwards/site-runtime/audit-log";
import { chunked, rowsPerInsert } from "@dustinedwards/site-runtime/d1";
import { callerName } from "@dustinedwards/site-runtime/mcp-server";

import type { Db } from "~/db";
import { mcpCalls } from "~/db/schema";

import { errorMessage } from "@dustinedwards/site-runtime/log";

import { maskEmailsInText } from "./redact";

// The call log: one append-only row per tool call, written at the door so it holds every call past
// authentication, including ones the SDK refused and nonexistent tools. It keeps the OUTCOME, never the data (a
// read's answer is the merchant's customers): whether it worked and the error text, emails masked. Each row also
// goes to site-runtime's hash-chained ToolCallLog (TOOL_CALL_LOG); mcp_calls is what Foxhound's pages read. A
// `started` row goes first, and a call that cannot be traced is refused.

/** Kept as "[redacted]". A confirm code approves one exact call (./confirm.server.ts). Samples are past emails that
 *  name customers and `email` is a customer's address, and this log is append-only, so account deletion could not take
 *  them out. */
const CREDENTIAL_ARGUMENTS = new Set(["slack_webhook_url", "confirm", "samples", "email"]);

type McpCallOutcome = "ok" | "tool_error" | "protocol_error";

export interface McpToolCallRequest {
  id: string | number;
  tool: string;
  arguments: Record<string, unknown>;
  meta?: Record<string, unknown>;
}

export interface McpCaller {
  accountId: string;
  apiKeyId: string;
  clientId: string | null;
}

export interface StartedCall {
  callId: string;
  correlationId: string;
}

interface JsonRpcMessage {
  id?: string | number | null;
  method?: string;
  params?: { name?: unknown; arguments?: unknown; _meta?: unknown };
  result?: {
    isError?: boolean;
    content?: { text?: unknown }[];
  };
  error?: { message?: unknown };
}

function messages(raw: unknown): JsonRpcMessage[] {
  const list = Array.isArray(raw) ? raw : [raw];
  return list.filter((m): m is JsonRpcMessage => !!m && typeof m === "object");
}

/** A notification (no id) is not a call: there is no result to log. */
export function toolCallsIn(body: unknown): McpToolCallRequest[] {
  return messages(body).flatMap((m) => {
    if (m.method !== "tools/call" || m.id === undefined || m.id === null) return [];
    const args = m.params?.arguments;
    const meta = m.params?._meta;
    return [
      {
        id: m.id,
        // A made-up tool name or argument name can hold an address too.
        tool: typeof m.params?.name === "string" ? maskEmailsInText(m.params.name) : "",
        arguments:
          args && typeof args === "object" && !Array.isArray(args)
            ? (args as Record<string, unknown>)
            : {},
        ...(meta && typeof meta === "object" && !Array.isArray(meta)
          ? { meta: meta as Record<string, unknown> }
          : {}),
      },
    ];
  });
}

export function answersIn(text: string, contentType: string | null): JsonRpcMessage[] {
  const payloads = (contentType ?? "").includes("text/event-stream")
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length).trim())
    : [text];
  return payloads.flatMap((payload) => {
    try {
      return messages(JSON.parse(payload));
    } catch {
      return [];
    }
  });
}

/** This server's refusals are JSON with an `error`; the SDK's own are plain text. */
function errorText(text: string): string {
  try {
    const { error } = JSON.parse(text) as { error?: unknown };
    return typeof error === "string" ? error : text;
  } catch {
    return text;
  }
}

function outcomeOf(answer: JsonRpcMessage | undefined): {
  outcome: McpCallOutcome;
  error: string | null;
} {
  if (!answer) return { outcome: "protocol_error", error: "No answer was returned for this call." };
  if (answer.error) return { outcome: "protocol_error", error: String(answer.error.message ?? "") };
  if (answer.result?.isError) {
    return {
      outcome: "tool_error",
      error: errorText(String(answer.result.content?.[0]?.text ?? "")),
    };
  }
  return { outcome: "ok", error: null };
}

function redactArguments(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactArguments);
  // An address can arrive under any name.
  if (typeof value === "string") return maskEmailsInText(value);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      maskEmailsInText(key),
      CREDENTIAL_ARGUMENTS.has(key) ? "[redacted]" : redactArguments(item),
    ]),
  );
}

function logName(caller: McpCaller): string {
  return callerName({ kind: "agent", principal: `key_${caller.apiKeyId}`, scopes: [] });
}

/** Throws when a row cannot be written. */
export async function startToolCalls(
  env: Env,
  server: { name: string; version: string },
  caller: McpCaller,
  calls: McpToolCallRequest[],
): Promise<StartedCall[]> {
  const started: StartedCall[] = [];
  for (const call of calls) {
    const ids = { callId: crypto.randomUUID(), correlationId: correlationId(call.meta) };
    await appendAudit(env, {
      ...ids,
      phase: "started",
      caller: logName(caller),
      tool: call.tool,
      args: await loggedArgs(redactArguments(call.arguments) as Record<string, unknown>),
      server,
      ...(caller.clientId ? { clientId: caller.clientId } : {}),
    });
    started.push(ids);
  }
  return started;
}

/** A failed write is reported, never turned into a call failure: the call already happened. */
export async function recordToolCalls(
  env: Env,
  server: { name: string; version: string },
  db: Db,
  caller: McpCaller,
  calls: McpToolCallRequest[],
  started: StartedCall[],
  answers: JsonRpcMessage[],
  now: Date,
): Promise<void> {
  if (calls.length === 0) return;
  const byId = new Map(
    answers.filter((a) => a.id !== undefined && a.id !== null).map((a) => [a.id, a]),
  );
  const rows = calls.map((call) => {
    const { outcome, error } = outcomeOf(byId.get(call.id));
    return {
      accountId: caller.accountId,
      apiKeyId: caller.apiKeyId,
      clientId: caller.clientId,
      tool: call.tool,
      arguments: redactArguments(call.arguments) as Record<string, unknown>,
      outcome,
      error: error === null ? null : maskEmailsInText(error),
      createdAt: now,
    };
  });
  for (const [i, row] of rows.entries()) {
    await recordAudit(env, {
      callId: started[i]?.callId ?? crypto.randomUUID(),
      phase: row.outcome === "protocol_error" ? "refused" : "finished",
      caller: logName(caller),
      tool: row.tool,
      args: await loggedArgs(row.arguments),
      result: { isError: row.outcome !== "ok", text: row.error ?? "ok" },
      server,
      ...(caller.clientId ? { clientId: caller.clientId } : {}),
      correlationId: started[i]?.correlationId ?? correlationId(),
    });
  }
  try {
    // rowsPerInsert(9) for nine columns; one db.batch keeps the log all-or-nothing.
    const [first, ...rest] = chunked(rows, rowsPerInsert(9)).map((part) =>
      db.insert(mcpCalls).values(part),
    );
    if (first !== undefined) await db.batch([first, ...rest]);
  } catch (err) {
    console.error(
      "mcp call log write failed:",
      caller.apiKeyId,
      rows.map((r) => r.tool).join(","),
      errorMessage(err),
    );
  }
}
