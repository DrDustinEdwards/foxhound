import { mcpScopes } from "@dustinedwards/site-runtime/mcp-server";

// Every grant can read; it can pause and stage only when the person allows changes on the consent page.

const SCOPES = mcpScopes("foxhound");
export const SCOPE_READ = SCOPES.read;
export const SCOPE_WRITE = SCOPES.write;
