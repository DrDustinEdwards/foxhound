import { eq } from "drizzle-orm";
import type { RouterContextProvider } from "react-router";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { sha256Hex } from "@dustinedwards/site-runtime/encoding";
import {
  allowedRedirects,
  DCR_CALLBACKS,
  registrationRefusal,
} from "@dustinedwards/site-runtime/mcp-login";
import type { Db } from "~/db";
import { oauthAuthorizationCodes, oauthClients } from "~/db";
import { generateSecret } from "~/lib/auth/mcp-tokens";
import { DEMO_ACCOUNT_ID_PREFIX, OAUTH_CODE_TTL_MS } from "~/lib/constants";
import { readJson, readText } from "@dustinedwards/site-runtime/body";
import { BODY_MAX_BYTES } from "~/lib/http/body";

import {
  isMetadataDocumentClientId,
  resolveMetadataDocumentClient,
} from "./client-metadata.server";
import { mcpResource, requestsWrite } from "./metadata";
import { isAcceptableRedirectUri, isRegisteredRedirect } from "./redirects";

// The OAuth provider. The access token is an ordinary one-hour fox_mcp_ key in api_keys (merchant scope, one
// account), verified by /mcp like any key, so the human-only actions have no tool to reach. The account is fixed
// at consent from the session and travels inside the code.
export const DEFAULT_CLIENT_NAME = "OAuth Client";

const MAX_CLIENT_NAME = 100;
const MAX_REDIRECT_URIS = 10;
export const MAX_FIELD = 2000;

/** RFC 7636. */
export const CHALLENGE_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export interface OAuthResult {
  status: number;
  body: Record<string, unknown>;
}

const NO_STORE_HEADERS = { "Cache-Control": "no-store", Pragma: "no-cache" } as const;

export function oauthResponse(result: OAuthResult, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { "Content-Type": "application/json", ...NO_STORE_HEADERS, ...extra },
  });
}

export function oauthPostOnly(): Response {
  return oauthResponse({ status: 405, body: { error: "invalid_request" } }, { Allow: "POST" });
}

/** Non-POST gets the 405. */
export function oauthPostAction(handle: (env: Env, request: Request) => Promise<Response>) {
  return async ({
    request,
    context,
  }: {
    request: Request;
    context: Readonly<RouterContextProvider>;
  }): Promise<Response> =>
    request.method === "POST"
      ? handle(context.get(cloudflareContext).env, request)
      : oauthPostOnly();
}

export function oauthError(status: number, error: string, description?: string): OAuthResult {
  return { status, body: description ? { error, error_description: description } : { error } };
}

export function plusMs(now: Date, ms: number): Date {
  return new Date(now.getTime() + ms);
}

export function asString(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

/** Null when the body cannot be read. */
export async function parseOAuthBody(request: Request): Promise<URLSearchParams | null> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/x-www-form-urlencoded")) {
    return new URLSearchParams(await readText(request, BODY_MAX_BYTES));
  }
  if (type.includes("application/json")) {
    try {
      const body = (await readJson(request, BODY_MAX_BYTES)) as Record<string, unknown>;
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(body ?? {})) if (typeof v === "string") params.set(k, v);
      return params;
    } catch (error) {
      if (error instanceof Response) throw error;
      return null;
    }
  }
  return null;
}

/** site-runtime's DCR_CALLBACKS and DCR_REDIRECT_URIS, as on the admin MCP. */
export function registrationCallbacks(env: Pick<Env, "DCR_REDIRECT_URIS">): string {
  return [...DCR_CALLBACKS, ...allowedRedirects(env.DCR_REDIRECT_URIS)].join(",");
}

/** Registering does nothing until a signed-in merchant approves. Every redirect URI must be in `allowed` exactly,
 *  because a code is delivered there. */
export async function registerClient(
  db: Db,
  body: unknown,
  now: Date,
  allowed: string,
): Promise<OAuthResult> {
  if (!body || typeof body !== "object") return oauthError(400, "invalid_client_metadata");
  const raw = body as Record<string, unknown>;

  const uris = raw.redirect_uris;
  if (
    !Array.isArray(uris) ||
    uris.length === 0 ||
    uris.length > MAX_REDIRECT_URIS ||
    !uris.every((u) => typeof u === "string" && isAcceptableRedirectUri(u))
  ) {
    return oauthError(400, "invalid_redirect_uri");
  }
  const refused = registrationRefusal(allowed, raw);
  if (refused) return oauthError(400, "invalid_redirect_uri", refused);
  const redirectUris = uris as string[];
  const clientName = (asString(raw.client_name)?.trim() || DEFAULT_CLIENT_NAME).slice(
    0,
    MAX_CLIENT_NAME,
  );

  const id = crypto.randomUUID();
  await db.insert(oauthClients).values({ id, clientName, redirectUris, createdAt: now });

  return {
    status: 201,
    body: {
      client_id: id,
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      // Public clients with PKCE only, whatever the request asked for.
      token_endpoint_auth_method: "none",
    },
  };
}

export type AuthorizeCheck =
  | {
      ok: true;
      clientId: string;
      clientName: string;
      redirectUris: string[];
      redirectUri: string;
      state: string | null;
      codeChallenge: string;
      /** Starts "Allow changes" ticked; the owner's tick decides. */
      wantsWrite: boolean;
      /** Known from its metadata document, so the code must record a client row. */
      metadataDocument: boolean;
    }
  | { ok: false; title: string; message: string };

/** Run on the way in and again on approve, so no hidden input is trusted. */
export async function checkAuthorizeRequest(
  db: Db,
  params: URLSearchParams,
  origin: string,
): Promise<AuthorizeCheck> {
  const clientId = asString(params.get("client_id"));
  const redirectUri = asString(params.get("redirect_uri"));
  const state = asString(params.get("state"));
  const codeChallenge = asString(params.get("code_challenge"));

  if (!clientId || !redirectUri) {
    return { ok: false, title: "Invalid request", message: "Missing client_id or redirect_uri." };
  }
  if (params.get("response_type") !== "code") {
    return {
      ok: false,
      title: "Unsupported response_type",
      message: "Only response_type=code is supported.",
    };
  }
  // PKCE S256 is mandatory; plain is deprecated in OAuth 2.1.
  if (
    !codeChallenge ||
    params.get("code_challenge_method") !== "S256" ||
    !CHALLENGE_SHAPE.test(codeChallenge)
  ) {
    return {
      ok: false,
      title: "PKCE required",
      message: "This authorization server requires PKCE with code_challenge_method=S256.",
    };
  }

  // RFC 8707: a request naming another resource is refused.
  const resource = asString(params.get("resource"));
  if (resource && resource !== mcpResource(origin)) {
    return {
      ok: false,
      title: "Invalid request",
      message: "This server issues access to its /mcp endpoint only.",
    };
  }

  // An https client_id is a metadata document, checked each time.
  const metadataDocument = clientId.length <= MAX_FIELD && isMetadataDocumentClientId(clientId);
  const client = metadataDocument
    ? await resolveMetadataDocumentClient(clientId, mcpResource(origin))
    : clientId.length > MAX_FIELD
      ? undefined
      : (
          await db
            .select({
              clientName: oauthClients.clientName,
              redirectUris: oauthClients.redirectUris,
            })
            .from(oauthClients)
            .where(eq(oauthClients.id, clientId))
            .limit(1)
        )[0];
  if (!client) {
    return {
      ok: false,
      title: "Unknown client",
      message: "This client is not registered with Foxhound.",
    };
  }
  // A metadata document's URIs never went through registration, so the scheme rules are applied here too.
  if (
    !isRegisteredRedirect(redirectUri, client.redirectUris) ||
    !isAcceptableRedirectUri(redirectUri)
  ) {
    return {
      ok: false,
      title: "Invalid redirect URI",
      message: "The redirect_uri does not match any URI registered for this client.",
    };
  }
  if (state && state.length > MAX_FIELD) {
    return { ok: false, title: "Invalid request", message: "The state parameter is too long." };
  }

  return {
    ok: true,
    clientId,
    clientName: client.clientName.slice(0, MAX_CLIENT_NAME),
    redirectUris: client.redirectUris,
    redirectUri,
    state,
    codeChallenge,
    wantsWrite: requestsWrite(params.get("scope")),
    metadataDocument,
  };
}

export interface IssueCodeInput {
  clientId: string;
  /** Recorded as the client row so the code and grant can name it. */
  metadataDocument: { clientName: string; redirectUris: string[] } | null;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  /** Resolved by the caller from the session. */
  accountId: string;
  userId: string;
  scopes: string[];
  /** Sent back as iss (RFC 9207). */
  issuer: string;
  now: Date;
}

/** Returns the redirect URL. Only the code's hash is stored. A demo account is refused, since /mcp refuses demo keys. */
export async function issueAuthorizationCode(
  db: Db,
  input: IssueCodeInput,
): Promise<string | null> {
  if (input.accountId.startsWith(DEMO_ACCOUNT_ID_PREFIX)) return null;
  const code = generateSecret();
  if (input.metadataDocument) {
    // Fetched for this request, so the row follows it.
    const row = {
      clientName: input.metadataDocument.clientName,
      redirectUris: input.metadataDocument.redirectUris,
    };
    await db
      .insert(oauthClients)
      .values({ id: input.clientId, ...row, createdAt: input.now })
      .onConflictDoUpdate({ target: oauthClients.id, set: row });
  }
  await db.insert(oauthAuthorizationCodes).values({
    id: crypto.randomUUID(),
    codeHash: await sha256Hex(code),
    clientId: input.clientId,
    accountId: input.accountId,
    userId: input.userId,
    redirectUri: input.redirectUri,
    codeChallenge: input.codeChallenge,
    scopes: input.scopes,
    expiresAt: plusMs(input.now, OAUTH_CODE_TTL_MS),
    createdAt: input.now,
  });
  const target = new URL(input.redirectUri);
  target.searchParams.set("code", code);
  if (input.state) target.searchParams.set("state", input.state);
  target.searchParams.set("iss", input.issuer);
  return target.toString();
}

/** `redirectUri` was already checked against the registration. */
export function denyRedirect(redirectUri: string, state: string | null, issuer: string): string {
  const target = new URL(redirectUri);
  target.searchParams.set("error", "access_denied");
  if (state) target.searchParams.set("state", state);
  target.searchParams.set("iss", issuer);
  return target.toString();
}
