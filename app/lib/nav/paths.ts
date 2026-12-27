// Client-safe, so the switcher component can read it.

/** /connect names the new account, then connects it through the Stripe App install. */
export const ADD_ACCOUNT_PATH = "/connect?add=1";

export const SETUP_PATH = "/setup";

/** The page a request is for: a client navigation's single-fetch request is `<pathname>.data`. */
export function pagePathname(pathname: string): string {
  return pathname.endsWith(".data") ? pathname.slice(0, -".data".length) : pathname;
}

/** /admin always resolves from the real session, never the demo cookie. */
export function isAdminPath(pathname: string): boolean {
  const page = pagePathname(pathname);
  return page === "/admin" || page.startsWith("/admin/");
}
