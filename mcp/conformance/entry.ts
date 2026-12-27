// Test-only, NEVER DEPLOYED. The official suite cannot complete an Access sign-in, so this mounts the real protocol layer and tools with a fixed read-only session and a stub admin API. The door is certified separately (auth-entry.ts).

import { SCOPE_READ } from "../src/scopes";
import { serveAdminMcp } from "../src/server";
import type { AdminMcpEnv } from "../src/env";

export { RateLimiter } from "@dustinedwards/site-runtime/rate-limit/durable-object";
export { ToolCallLog } from "@dustinedwards/site-runtime/audit-log";

const EMPTY_API = { fetch: async () => Response.json({ ok: true, data: {} }) };

export default {
  fetch(request: Request, env: AdminMcpEnv) {
    return serveAdminMcp(
      request,
      { ...env, FOXHOUND: EMPTY_API, FOXHOUND_ADMIN_API_KEY: "conformance-key-not-a-secret-0000" },
      {
        actor: "admin@conformance.invalid",
        client: "conformance suite",
        scopes: [SCOPE_READ],
      },
    );
  },
};
