// Nav paths that more than one module has to agree on. Client-safe: no server
// imports, so the switcher component can read it.

/** Where the switcher's "+ Add account" row goes. */
export const ADD_ACCOUNT_PATH = "/connect/additional";

/** The page a request is for: a client navigation's single-fetch request is `<pathname>.data`. */
export function pagePathname(pathname: string): string {
  return pathname.endsWith(".data") ? pathname.slice(0, -".data".length) : pathname;
}
