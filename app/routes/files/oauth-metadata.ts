import { authorizationServerMetadata } from "~/lib/oauth/metadata";

import type { Route } from "./+types/oauth-metadata";

// RFC 8414 discovery, mounted at both paths because Claude.ai probes both. Any origin may read it: a browser-based MCP client fetches it cross-origin.
export function loader({ request }: Route.LoaderArgs) {
  const origin = new URL(request.url).origin;
  return Response.json(authorizationServerMetadata(origin), {
    headers: { "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" },
  });
}
