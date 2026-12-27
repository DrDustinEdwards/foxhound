import { ApiLegError, callApi } from "@dustinedwards/site-runtime/mcp-server";

import type { AdminMcpEnv } from "./env";

// The one way into Foxhound: the admin API over the FOXHOUND service binding. EVERY CALL CARRIES TWO CREDENTIALS: the admin key says the caller is this Worker, the acting admin's email says which person; the API re-checks it against ADMIN_EMAIL every call, so a removed admin's grant stops at once. All rules are the API's.

const ADMIN_API_PREFIX = "/api/admin/v1";

/** A service binding ignores the host; it only has to be a valid URL. */
const BINDING_ORIGIN = "https://foxhound.internal";

const LEG = {
  binding: "FOXHOUND",
  token: "FOXHOUND_ADMIN_API_KEY",
  api: "Foxhound's admin API",
  userAgent: "foxhound-admin-mcp",
};

export type ApiResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: number; error: string };

export interface ApiCall {
  method: "GET" | "POST";
  path: string;
  query?: Record<string, string | undefined>;
  body?: Record<string, unknown>;
  /** The tool call's abort signal: callApi stops the request when the client leaves. */
  signal?: AbortSignal;
}

export async function callAdminApi(
  env: AdminMcpEnv,
  actor: string,
  call: ApiCall,
): Promise<ApiResult> {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(call.query ?? {})) {
    if (value !== undefined && value !== "") search.set(name, value);
  }
  const query = search.toString();
  const path = `${ADMIN_API_PREFIX}${call.path}${query ? `?${query}` : ""}`;
  try {
    const answer = await callApi({ ...env, SITE_ORIGIN: BINDING_ORIGIN }, LEG, path, {
      method: call.method,
      headers: { "Foxhound-Acting-Admin": actor },
      json: call.method === "POST" ? (call.body ?? {}) : undefined,
      signal: call.signal,
    });
    const payload = answer.body as { ok?: boolean; data?: unknown; error?: unknown } | null;
    if (answer.ok && payload?.ok === true)
      return { ok: true, data: (payload.data ?? {}) as Record<string, unknown> };
    return {
      ok: false,
      status: answer.status,
      error:
        typeof payload?.error === "string" ? payload.error : `Foxhound answered ${answer.status}.`,
    };
  } catch (err) {
    // Unreachable rethrows, so its cause (not written for an agent) stays in the log.
    if (!(err instanceof ApiLegError) || err.kind === "unreachable") throw err;
    return { ok: false, status: err.status ?? 503, error: err.message };
  }
}
