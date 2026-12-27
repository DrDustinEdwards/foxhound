import { protectedResourceMetadata } from "~/lib/oauth/metadata";

import type { Route } from "./+types/oauth-protected-resource";

// RFC 9728 metadata for /mcp, which every /mcp 401 points at. Also mounted at the /mcp suffix (RFC 9728 section 3.1). The shared Worker sends an answer with no Cache-Control as private, no-store.
export function loader({ request }: Route.LoaderArgs) {
  const origin = new URL(request.url).origin;
  return Response.json(protectedResourceMetadata(origin), {
    headers: { "Access-Control-Allow-Origin": "*" },
  });
}
