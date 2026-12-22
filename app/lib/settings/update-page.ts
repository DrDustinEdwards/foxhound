/** Bound on the page's address, in a client-safe module because the form renders it as `maxLength`. */
export const UPDATE_PAGE_URL_MAX_LENGTH = 500;

/** A public host name: letters, digits and hyphens between dots, ending in a label that is not all digits, so an IP
 *  address (which URL writes as dotted numbers or in brackets) and a bare name such as localhost do not match. */
const PUBLIC_HOST = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?=[a-z0-9-]*[a-z])[a-z0-9-]{2,}$/;

/**
 * The merchant's own page for changing a card, as it is stored and linked, or null when the text is not an address
 * their customers could safely be sent to: https, on a public host name, with no user name, password or port.
 */
export function parseUpdatePageUrl(value: string): string | null {
  const text = value.trim();
  if (!text || text.length > UPDATE_PAGE_URL_MAX_LENGTH || /\s/.test(text)) return null;
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  if (!PUBLIC_HOST.test(url.hostname) || url.hostname.endsWith(".localhost")) return null;
  return url.href.length <= UPDATE_PAGE_URL_MAX_LENGTH ? url.href : null;
}
