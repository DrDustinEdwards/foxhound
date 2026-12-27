// What the Admin MCP Worker is given, and nothing more: it shares no binding with the app (no D1, Stripe key, money writer or queue). Its one way in is FOXHOUND, a service binding to the foxhound Worker.

import type { AdminMcpEnv as DoorEnv } from "@dustinedwards/site-runtime/admin-mcp";

interface ServiceBinding {
  fetch(request: Request): Promise<Response>;
}

export interface AdminMcpEnv extends DoorEnv {
  /** Service binding to the foxhound Worker. The only route to Foxhound. */
  FOXHOUND: ServiceBinding;
  /** The mcp_admin key (issued in the admin area, Operations). Secret. */
  FOXHOUND_ADMIN_API_KEY?: string;
}
