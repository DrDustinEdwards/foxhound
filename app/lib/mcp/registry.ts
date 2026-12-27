import type { Db } from "~/db";

import { redactToolResult } from "./redact";

// Every tool in ./tools.server.ts passes this gate at load. The HUMAN-FOREVER five (dispute submission, account
// cancel, Stripe disconnect and connect, any outcome or billing write) are blocked twice: structurally (a key
// resolves to an account, never a user) and by `defineToolRegistry` THROWING on a denied name.

/** Matched as substrings of the lowercased name: the risk is "disputes_submit_evidence", not the exact name. */
export const DENIED_TOOL_FRAGMENTS: readonly string[] = [
  "submit_dispute",
  "dispute_submit",
  "approve_dispute",
  "dispute_approval",
  "cancel_account",
  "account_cancel",
  "disconnect",
  "connect_stripe",
  "stripe_connect",
  "add_account",
  // Account deletion: a person deletes their own account, signed in; no key or agent ever can.
  "delete_account",
  "account_delete",
  "delete_user",
  "user_delete",
  // Turning auto-submit on is the merchant's standing approval to submit evidence: only on /settings/disputes.
  "auto_submit",
  "autosubmit",
  "record_outcome",
  "outcome",
  "invoice_create",
  "create_invoice",
  "charge",
  "refund",
  "issue_key",
  "create_api_key",
  "api_key_create",
];

/** Declared here to avoid an import cycle. No user and no session, which is what makes the HUMAN-FOREVER five
 *  hold by construction. */
export interface McpToolContext {
  env: Env;
  db: Db;
  accountId: string;
  now: Date;
  /** Built from the verified bearer key, so a write records its author in the same batch and cannot name another. */
  trace: { apiKeyId: string; tool: string; now: Date };
}

/** All required: a missing destructiveHint defaults to true. */
export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

interface McpToolDescriptor {
  name: string;
  title: string;
  description: string;
  /** MCP's `inputSchema` is JSON Schema. */
  inputSchema: {
    type: "object";
    additionalProperties: false;
    properties?: Record<string, unknown>;
    required?: string[];
  };
  /** The SDK checks every successful result against it. */
  outputSchema?: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  annotations: McpToolAnnotations;
}

/** No tool takes an account as an argument, so an agent cannot be talked into changing it. */
export interface McpTool extends McpToolDescriptor {
  /** Declared, never read from readOnlyHint (a hint is not authorization); the registry refuses a disagreement. */
  scope: "read" | "write";
  execute: (ctx: McpToolContext, args: Record<string, unknown>) => Promise<unknown>;
}

export interface McpToolRegistry {
  list(): McpToolDescriptor[];
  get(name: string): McpTool | null;
}

export function isDeniedToolName(name: string): boolean {
  const lower = name.toLowerCase();
  return DENIED_TOOL_FRAGMENTS.some((fragment) => lower.includes(fragment));
}

/** The tool did nothing. The only error whose message is written for the agent, so the only one that reaches it. */
export class ToolInputError extends Error {}

const TOOL_NAME_PATTERN = /^foxhound(_[a-z]+){2,}$/;

/** Throws rather than filters (a silently dropped tool would ship). */
export function defineToolRegistry(tools: McpTool[]): McpToolRegistry {
  const byName = new Map<string, McpTool>();
  for (const tool of tools) {
    if (isDeniedToolName(tool.name)) {
      throw new Error(
        `MCP tool "${tool.name}" is on the HUMAN-FOREVER denylist and cannot be registered`,
      );
    }
    if (!TOOL_NAME_PATTERN.test(tool.name)) {
      throw new Error(`MCP tool "${tool.name}" is not named foxhound_{action}_{resource}`);
    }
    if (byName.has(tool.name)) {
      throw new Error(`MCP tool "${tool.name}" is registered twice`);
    }
    if ((tool.scope === "read") !== tool.annotations.readOnlyHint) {
      throw new Error(
        `MCP tool "${tool.name}" declares scope ${tool.scope} but readOnlyHint ${tool.annotations.readOnlyHint}`,
      );
    }
    // Wrapped here, not at the handler, because `get()` hands the tool to any caller.
    byName.set(tool.name, {
      ...tool,
      execute: async (ctx, args) => redactToolResult(await tool.execute(ctx, args)),
    });
  }
  return {
    list: () =>
      [...byName.values()].map(
        ({ name, title, description, inputSchema, outputSchema, annotations }) => ({
          name,
          title,
          description,
          inputSchema,
          ...(outputSchema ? { outputSchema } : {}),
          annotations,
        }),
      ),
    get: (name: string) => byName.get(name) ?? null,
  };
}

/** The transport's default, so tests can drive it without the tool module's imports. */
export const EMPTY_REGISTRY: McpToolRegistry = defineToolRegistry([]);
