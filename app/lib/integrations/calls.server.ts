import { readText } from "@dustinedwards/site-runtime/body";
import { safeEqual } from "@dustinedwards/site-runtime/compare";
import { hmacSha256Hex } from "@dustinedwards/site-runtime/encoding";
import { clientIp, jsonResponse } from "@dustinedwards/site-runtime/http";
import { logEvent, OWASP_EVENTS, requestFields } from "@dustinedwards/site-runtime/log";
import { checkRateLimit } from "@dustinedwards/site-runtime/mcp-server";

import { getDb } from "~/db";
import { rateLimiterOf } from "~/lib/bindings.server";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import { RATE_LIMIT_MCP_ANON } from "~/lib/http/rate-limit-buckets";

import { intercomCard } from "./intercom.server";
import { workspaceRemoved } from "./oauth.server";
import { slackCommand, slackEvent } from "./slack.server";

// /api/tools/*: what Slack and Intercom send us. Nothing here is a merchant's sign-in, so a call is believed only when
// it is signed with that tool's own secret.

/** Slack's own window for a signature's age, in seconds. */
const SIGNATURE_WINDOW_SECONDS = 300;

async function signed(secret: string | undefined, payload: string, given: string | null) {
  return Boolean(secret) && (await safeEqual(given, await hmacSha256Hex(secret!, payload)));
}

/** https://docs.slack.dev/authentication/verifying-requests-from-slack */
async function fromSlack(env: Env, headers: Headers, body: string): Promise<boolean> {
  const at = headers.get("X-Slack-Request-Timestamp") ?? "";
  const given = headers.get("X-Slack-Signature") ?? "";
  if (!given.startsWith("v0=")) return false;
  if (!(Math.abs(Date.now() / 1000 - Number(at || NaN)) <= SIGNATURE_WINDOW_SECONDS)) return false;
  return signed(env.SLACK_SIGNING_SECRET, `v0:${at}:${body}`, given.slice("v0=".length));
}

const fromIntercom = (env: Env, headers: Headers, body: string) =>
  signed(env.INTERCOM_CLIENT_SECRET, body, headers.get("X-Body-Signature"));

function parsed(body: string): Record<string, never> | null {
  try {
    const value: unknown = JSON.parse(body);
    return value !== null && typeof value === "object" ? (value as Record<string, never>) : null;
  } catch {
    return null;
  }
}

export async function toolReply(request: Request, env: Env, path: string): Promise<Response> {
  const call = path.slice("/api/tools/".length);
  if (request.method !== "POST") return jsonResponse({ error: "Not found" }, 404);
  const body = await readText(request, BODY_MAX_BYTES);
  const unsigned = () => {
    logEvent(OWASP_EVENTS.signInFailure, { ...requestFields(request), door: call });
    return jsonResponse({ error: "Not signed" }, 401);
  };
  const malformed = () => jsonResponse({ error: "Not JSON" }, 400);

  switch (call) {
    case "slack/command":
      if (!(await fromSlack(env, request.headers, body))) return unsigned();
      return slackCommand(env, new URLSearchParams(body));
    // Slack reports a press of a message's link button, and shows a warning when nothing answers.
    case "slack/action":
      return (await fromSlack(env, request.headers, body)) ? new Response(null) : unsigned();
    case "slack/events": {
      if (!(await fromSlack(env, request.headers, body))) return unsigned();
      const event = parsed(body);
      return event ? slackEvent(env, event) : malformed();
    }
    case "intercom/card": {
      if (!(await fromIntercom(env, request.headers, body))) return unsigned();
      const inbox = parsed(body);
      return inbox ? jsonResponse(await intercomCard(env, inbox)) : malformed();
    }
    case "intercom/uninstalled": {
      const workspace: unknown = parsed(body)?.app_id;
      if (typeof workspace !== "string") return malformed();
      const { allowed } = await checkRateLimit(
        rateLimiterOf(env),
        `api-anon:${clientIp(request)}`,
        RATE_LIMIT_MCP_ANON.max,
      );
      if (!allowed) return jsonResponse({ error: "Too many requests" }, 429);
      await workspaceRemoved(env, getDb(env), "intercom", workspace);
      return new Response(null);
    }
    default:
      return jsonResponse({ error: "Not found" }, 404);
  }
}
