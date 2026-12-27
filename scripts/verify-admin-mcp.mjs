// The live gate's verify for the admin MCP Worker (ci.yml, admin-mcp-deploy), run by devkit's worker-deploy.yml. Exit 0 passes, 1 refuses (rollback), 3 undecided. No imports: the live gate does not install.
// Checks the protected-resource metadata, a 403 for a foreign Origin (DNS rebinding) and a 401 with no token.

const ORIGIN = "https://admin-mcp.foxhoundapp.com";
const RESOURCE = `${ORIGIN}/mcp`;
const ATTEMPTS = 6;
const WAIT_MS = 10_000;

const post = (headers) =>
  fetch(RESOURCE, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    signal: AbortSignal.timeout(15_000),
  });

async function check() {
  const meta = await fetch(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (meta.status !== 200) return `protected-resource metadata answered ${meta.status}`;
  const body = await meta.json().catch(() => ({}));
  if (body.resource !== RESOURCE)
    return `protected-resource metadata names ${JSON.stringify(body.resource)}, not ${RESOURCE}`;
  const foreign = await post({ Origin: "https://evil.example" });
  if (foreign.status !== 403)
    return `/mcp with a foreign Origin answered ${foreign.status}, not 403`;
  const bare = await post({});
  if (bare.status !== 401) return `/mcp with no token answered ${bare.status}, not 401`;
  if (!(bare.headers.get("WWW-Authenticate") ?? "").includes("resource_metadata="))
    return "/mcp 401 has no resource_metadata in WWW-Authenticate";
  return "";
}

let last = "no attempt ran";
let reached = false;
for (let i = 1; i <= ATTEMPTS; i++) {
  try {
    last = await check();
    reached = true;
    if (!last) {
      console.log(`admin MCP verified live at ${ORIGIN}.`);
      process.exit(0);
    }
  } catch (error) {
    last = `could not reach ${ORIGIN}: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (i < ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
}
console.error(`::error::admin MCP verify: ${last}`);
process.exit(reached ? 1 : 3);
