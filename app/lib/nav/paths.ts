// Nav paths that more than one module has to agree on. Client-safe: no server
// imports, so the switcher component can read it.

/** Where the switcher's "+ Add a business" row goes: /connect names the new account, then connects it through the
 *  Stripe App install. */
export const ADD_ACCOUNT_PATH = "/connect?add=1";

/** The page that starts recovery on a new account (routes/app/setup.tsx). */
export const SETUP_PATH = "/setup";

/** The page a request is for: a client navigation's single-fetch request is `<pathname>.data`. */
export function pagePathname(pathname: string): string {
  return pathname.endsWith(".data") ? pathname.slice(0, -".data".length) : pathname;
}

/** The admin's pages. /admin always resolves from the real session, never the demo cookie, and takes the admin's own look. */
export function isAdminPath(pathname: string): boolean {
  const page = pagePathname(pathname);
  return page === "/admin" || page.startsWith("/admin/");
}
