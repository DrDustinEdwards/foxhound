// Redirect URI rules, shared by the page, endpoints and tests.

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Loopback ports are ignored; everything else must match exactly. */
function normalizeForMatch(uri: string): string {
  try {
    const u = new URL(uri);
    if (u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname)) {
      u.port = "";
      return u.toString();
    }
    return uri;
  } catch {
    return uri;
  }
}

export function isRegisteredRedirect(provided: string, registered: readonly string[]): boolean {
  if (registered.includes(provided)) return true;
  const normalized = normalizeForMatch(provided);
  return registered.some((r) => normalizeForMatch(r) === normalized);
}

/** The one the code was issued for, loopback ports aside. */
export function redirectUriMatchesCode(provided: string, stored: string): boolean {
  return provided === stored || normalizeForMatch(provided) === normalizeForMatch(stored);
}

/** Never allowed: a consent page is no place to launch a system tool. */
const REFUSED_SCHEMES = new Set([
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "blob:",
  "about:",
  "filesystem:",
  "view-source:",
  "jar:",
  "search-ms:",
  "search:",
  "shell:",
  "mk:",
  "its:",
  "hcp:",
  "intent:",
  "ftp:",
  "ws:",
  "wss:",
  "ldap:",
  "smb:",
  "mailto:",
  "tel:",
  "sms:",
]);

/** Windows protocol handlers (ms-msdt, ms-settings, ...). */
const REFUSED_SCHEME_PREFIX = "ms-";

export function isAcceptableRedirectUri(uri: string): boolean {
  if (uri.length > 2000) return false;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash || uri.includes("#")) return false;
  if (REFUSED_SCHEMES.has(u.protocol) || u.protocol.startsWith(REFUSED_SCHEME_PREFIX)) return false;
  if (u.protocol === "https:") return u.hostname.length > 0;
  if (u.protocol === "http:") return LOOPBACK_HOSTS.has(u.hostname);
  // A private-use scheme (RFC 8252 section 7.1).
  return /^[a-z][a-z0-9+.-]*:$/.test(u.protocol);
}

/**
 * ONLY THIS ORIGIN MAY APPROVE a code: a cross-site post with a signed-in cookie would get a code for the
 * attacker's challenge. Does not rely on SameSite=Lax alone.
 */
export function isSameOriginPost(request: Request): boolean {
  const self = new URL(request.url).origin;
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  // A browser sends at least one of the two on a form post, so neither means not a browser's own form.
  if (!origin && !site) return false;
  return !(origin && origin !== self) && !(site && site !== "same-origin");
}
