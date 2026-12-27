// Client-safe, so the switcher component can read it.

/** /connect names the new account, then connects it through the Stripe App install. */
export const ADD_ACCOUNT_PATH = "/connect?add=1";

export const SETUP_PATH = "/setup";

/** The page a request is for: a client navigation's single-fetch request is `<pathname>.data`. */
export function pagePathname(pathname: string): string {
  return pathname.endsWith(".data") ? pathname.slice(0, -".data".length) : pathname;
}

/** The list behind each page about one record, by the record page's parent path. */
const RECORD_LISTS: Readonly<Record<string, string>> = {
  "/audit/results": "/audit/dashboard",
  "/billing/invoices": "/billing",
  "/disputes": "/disputes/dashboard",
  "/intelligence/customers": "/intelligence/customers",
  "/recovery/payments": "/recovery/payments",
};

/** Where an account switch lands: the same page, or the list when the page is one record, which the other account does not have. */
export function pageAfterSwitch({
  pathname,
  search,
}: {
  pathname: string;
  search: string;
}): string {
  const list = RECORD_LISTS[pathname.slice(0, pathname.lastIndexOf("/"))];
  return list && list !== pathname ? list : pathname + search;
}

/** /admin always resolves from the real session, never the demo cookie. */
export function isAdminPath(pathname: string): boolean {
  const page = pagePathname(pathname);
  return page === "/admin" || page.startsWith("/admin/");
}
