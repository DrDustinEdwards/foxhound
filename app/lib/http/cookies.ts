import { hostCookie } from "@dustinedwards/site-runtime/headers";

const HOST_PREFIX = "__Host-";

/** `name` is the full __Host- name; `maxAge: 0` ends the cookie. */
export function setHostCookie(name: string, value: string, maxAge: number): string {
  if (!name.startsWith(HOST_PREFIX)) throw new Error(`${name} is not a __Host- cookie name`);
  return hostCookie(name.slice(HOST_PREFIX.length), value, { maxAge });
}

/** site-runtime's readCookie takes the name without its `__Host-` or `__Secure-` prefix. */
export function bare(name: string): string {
  return name.replace(/^__(?:Host|Secure)-/, "");
}
