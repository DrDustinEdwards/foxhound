import { SITE_ORIGIN } from "~/lib/seo/jsonld";

export const ENDPOINT_MAX_LENGTH = 2000;

export const ENDPOINT_ERROR = "Enter a public web address starting with https://";

/** The address a merchant wants events posted to, or null. The Worker fetches it, so only a public https host by name:
 *  no IP address, no local or internal name, no credentials, no other port, and never Foxhound itself. */
export function readEndpoint(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > ENDPOINT_MAX_LENGTH) return null;
  const url = URL.parse(raw.trim());
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password) return null;
  const host = url.hostname.replace(/\.$/, "").toLowerCase();
  // The URL parser writes every spelling of an IPv4 address as four numbers, so a name whose last label is not a word is one.
  if (!/\.[a-z][a-z0-9-]*$/.test(host)) return null;
  if (/\.(local|localhost|internal|lan|home|corp|arpa|test|invalid|onion)$/.test(host)) return null;
  const own = new URL(SITE_ORIGIN).hostname;
  if (host === own || host.endsWith(`.${own}`)) return null;
  url.hash = "";
  return url.href;
}
