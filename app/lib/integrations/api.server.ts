import { bearerToken } from "@dustinedwards/site-runtime/agent-keys";
import { readJson } from "@dustinedwards/site-runtime/body";
import { clientIp, jsonResponse } from "@dustinedwards/site-runtime/http";
import { logEvent, OWASP_EVENTS, requestFields } from "@dustinedwards/site-runtime/log";
import { checkRateLimit } from "@dustinedwards/site-runtime/mcp-server";

import { getDb, type Db } from "~/db";
import { appOrigin } from "~/lib/app-origin";
import { rateLimiterOf } from "~/lib/bindings.server";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import { RATE_LIMIT_MCP, RATE_LIMIT_MCP_ANON } from "~/lib/http/rate-limit-buckets";

import { customerByEmail } from "./customer.server";
import { ENDPOINT_ERROR, readEndpoint } from "./endpoint";
import { EVENT_TYPES, isEventType, readEventTypes } from "./events";
import { integrationKeyLive, verifyIntegrationKey } from "./keys.server";
import { readEventData, recentSubjects } from "./payload.server";
import { addWebhook, getIntegration, removeIntegration } from "./store.server";

// /api/v1: what Zapier and a merchant's own code call with an integration key. It reads, and it adds and removes the
// key's own webhooks. Nothing here retries a card, emails a customer or answers a dispute.

const API_PREFIX = "/api/v1/";

const reply = (body: unknown, status = 200, headers?: Record<string, string>) =>
  jsonResponse(body, status, { "Cache-Control": "private, no-store", ...headers });

const refuse = (status: number, message: string, headers?: Record<string, string>) =>
  reply({ error: message }, status, headers);

interface Caller {
  env: Env;
  db: Db;
  origin: string;
  keyId: string;
  accountId: string;
  accountName: string | null;
}

async function createWebhook(caller: Caller, request: Request): Promise<Response> {
  const body = (await readJson(request, BODY_MAX_BYTES)) as { url?: unknown; events?: unknown };
  const url = readEndpoint(body?.url);
  if (!url) return refuse(400, ENDPOINT_ERROR);
  const events = readEventTypes(body.events);
  if (events.length === 0)
    return refuse(400, `events must list one or more of: ${EVENT_TYPES.join(", ")}`);
  const added = await addWebhook(caller.env, caller.db, {
    accountId: caller.accountId,
    apiKeyId: caller.keyId,
    url,
    events,
  });
  if (!added)
    return refuse(409, "This account has as many connections as it can. Remove one first.");
  // A key revoked while this ran had its endpoints ended before this one existed.
  if (!(await integrationKeyLive(caller.db, caller.keyId))) {
    await removeIntegration(caller.db, caller.accountId, added.id);
    return refuse(401, "Unknown or revoked key", { "WWW-Authenticate": "Bearer" });
  }
  return reply({ ...added, url, events }, 201);
}

async function deleteWebhook(caller: Caller, id: string): Promise<Response> {
  // Only what this key made, so one tool's key cannot end another's.
  const found = await getIntegration(caller.db, caller.accountId, id);
  if (found?.apiKeyId !== caller.keyId) return refuse(404, "No such webhook");
  await removeIntegration(caller.db, caller.accountId, id);
  return reply({ deleted: true });
}

/** The three newest, which is what a tool being set up shows, or up to 20 with ?limit=. */
async function recentEvents(caller: Caller, type: string, asked: string | null): Promise<Response> {
  if (!isEventType(type)) return refuse(404, "No such event");
  const limit = Number(asked ?? 3);
  if (!Number.isInteger(limit) || limit < 1 || limit > 20)
    return refuse(400, "limit must be 1 to 20");
  const { db, accountId, origin } = caller;
  const subjects = await recentSubjects(db, accountId, type, limit);
  const events = await Promise.all(
    subjects.map(async ({ id, at }) => ({
      id: `${type}:${id}`,
      type,
      timestamp: at.toISOString(),
      data: await readEventData(db, accountId, origin, type, id),
    })),
  );
  return reply({ events: events.filter((event) => event.data) });
}

/** A Plain customer card (https://www.plain.com/docs/customer-cards/protocol): one card for each key asked for, and
 *  null components for a customer with nothing to show, which Plain hides. */
async function plainCards(caller: Caller, request: Request): Promise<Response> {
  const body = (await readJson(request, BODY_MAX_BYTES)) as {
    cardKeys?: unknown;
    customer?: { email?: unknown };
  } | null;
  const email = body?.customer?.email;
  if (!Array.isArray(body?.cardKeys) || typeof email !== "string")
    return refuse(400, "cardKeys and customer.email are required");
  const { lines } = await customerByEmail(caller.db, caller.accountId, caller.origin, email);
  const components = lines.flatMap(({ title, detail, url }) => [
    { componentPlainText: { plainText: title } },
    { componentPlainText: { plainText: detail, plainTextSize: "S", plainTextColor: "MUTED" } },
    ...(url
      ? [{ componentLinkButton: { linkButtonLabel: "Open in Foxhound", linkButtonUrl: url } }]
      : []),
  ]);
  return reply({
    cards: body.cardKeys.map((key: unknown) => ({
      key,
      components: components.length > 0 ? components : null,
    })),
  });
}

async function route(caller: Caller, request: Request, url: URL): Promise<Response> {
  const [resource, id, view, ...rest] = url.pathname.slice(API_PREFIX.length).split("/");
  const call = `${request.method} ${resource}`;
  if (rest.length === 0) {
    if (call === "GET account" && !id)
      return reply({ id: caller.accountId, name: caller.accountName });
    if (call === "GET customers" && !id) {
      // A helpdesk that puts the address in unencoded sends its "+" as a space, which no address has.
      const email = url.searchParams.get("email")?.trim().replaceAll(" ", "+");
      if (!email) return refuse(400, "email is required");
      return reply(await customerByEmail(caller.db, caller.accountId, caller.origin, email));
    }
    if (call === "POST cards" && id === "plain" && !view) return plainCards(caller, request);
    if (call === "GET events" && id && view === "recent")
      return recentEvents(caller, id, url.searchParams.get("limit"));
    if (call === "POST webhooks" && !id) return createWebhook(caller, request);
    if (call === "DELETE webhooks" && id && !view) return deleteWebhook(caller, id);
  }
  return refuse(404, "Not found");
}

export async function integrationApiReply(request: Request, env: Env, url: URL): Promise<Response> {
  const limiter = rateLimiterOf(env);
  const limited = (retryAfter: number) =>
    refuse(429, "Too many requests", { "Retry-After": String(retryAfter) });

  const db = getDb(env);
  const token = bearerToken(request.headers.get("authorization"));
  const key = token ? await verifyIntegrationKey(db, token, new Date()) : null;
  if (!key) {
    // Spent only on a failure, as /mcp's is, and one answer for every reason.
    const guess = await checkRateLimit(
      limiter,
      `api-anon:${clientIp(request)}`,
      RATE_LIMIT_MCP_ANON.max,
    );
    logEvent(OWASP_EVENTS.signInFailure, { ...requestFields(request), door: "api" });
    return guess.allowed
      ? refuse(401, "Unknown or revoked key", { "WWW-Authenticate": "Bearer" })
      : limited(guess.retryAfter);
  }
  const spent = await checkRateLimit(limiter, `api:${key.keyId}`, RATE_LIMIT_MCP.max);
  if (!spent.allowed) return limited(spent.retryAfter);
  return route({ env, db, origin: appOrigin(env), ...key }, request, url);
}
