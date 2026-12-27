// CIMD (MCP authorization spec): an unregistered client's client_id is the https URL of a JSON document naming it
// and its redirect URIs. The library is imported only for such an id.

import { errorMessage } from "@dustinedwards/site-runtime/log";

import { OAUTH_PATHS } from "./metadata";

export interface MetadataDocumentClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
}

/** Else an id this server minted at registration. */
export function isMetadataDocumentClientId(clientId: string): boolean {
  return clientId.startsWith("https://");
}

/**
 * Null when it cannot be fetched, fails a check, or is not a "none" (public, PKCE) client: Foxhound issues no
 * secrets and verifies no client keys.
 */
export async function resolveMetadataDocumentClient(
  clientId: string,
  resource: string,
): Promise<MetadataDocumentClient | null> {
  const { getOAuthApi } = await import("@cloudflare/workers-oauth-provider");
  // Only the client lookup is used; nothing serves its routes or touches its KV.
  const notServed = { fetch: async () => new Response(null, { status: 404 }) };
  const library = getOAuthApi(
    {
      apiRoute: OAUTH_PATHS.mcp,
      apiHandler: notServed,
      defaultHandler: notServed,
      resourceMetadata: { resource },
      authorizeEndpoint: OAUTH_PATHS.authorize,
      tokenEndpoint: OAUTH_PATHS.token,
      clientIdMetadataDocumentEnabled: true,
    },
    {},
  );
  try {
    const client = await library.lookupClient(clientId);
    if (!client || client.tokenEndpointAuthMethod !== "none") return null;
    const clientName = client.clientName?.trim();
    if (!clientName) return null;
    return { clientId, clientName, redirectUris: client.redirectUris };
  } catch (error) {
    // The person sees "Unknown client".
    console.warn("client metadata document refused:", clientId, errorMessage(error));
    return null;
  }
}
