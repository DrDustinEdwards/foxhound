import {
  CONFIRM_TTL_SECONDS,
  mintConfirm,
  redeemConfirm,
} from "@dustinedwards/site-runtime/confirm-token";

import { linkKeys } from "~/lib/http/signed-token";

import type { McpToolContext } from "./registry";

// A destructive call does nothing the first time: it answers what it would change and a `confirm` code to show the
// merchant. The code is signed, tied to that exact action (account, key, tool, arguments) and short-lived.
// Stateless. It is not proof the merchant read it.

export const CONFIRM_ARGUMENT = "confirm";

export const CONFIRM_PROPERTY = {
  type: "string",
  description:
    "The confirm code from a first call. A call without it changes nothing and answers what it would change and a code; a second call with the same arguments and that code makes the change the merchant approved.",
} as const;

export const CONFIRM_RESULT_FIELDS = ["confirmation_required", "would", "confirm", "expires_at"];

function bound(ctx: McpToolContext, tool: string, args: Record<string, unknown>) {
  const { [CONFIRM_ARGUMENT]: _code, ...rest } = args;
  return { k: "mcp-confirm", a: ctx.accountId, key: ctx.trace.apiKeyId, tool, args: rest };
}

/** Null when `args` carries a good code for exactly this call; otherwise the answer to send, with a fresh code. */
export async function confirmationNeeded(
  ctx: McpToolContext,
  tool: string,
  args: Record<string, unknown>,
  would: string,
): Promise<Record<string, unknown> | null> {
  const keys = linkKeys(ctx.env);
  const claims = bound(ctx, tool, args);
  const now = ctx.now.getTime();
  const presented = args[CONFIRM_ARGUMENT];
  const offered = typeof presented === "string" && presented.length > 0;
  if (offered && (await redeemConfirm({ keys, token: presented, expect: claims, now })).ok)
    return null;
  const { token, expiresAt } = await mintConfirm({
    keys,
    claims,
    ttlSeconds: CONFIRM_TTL_SECONDS,
    now,
  });
  return {
    confirmation_required: true,
    would,
    confirm: token,
    expires_at: expiresAt,
    ...(offered
      ? {
          note: "That confirm code does not match this exact call, or it has expired. Nothing was changed.",
        }
      : {}),
  };
}
