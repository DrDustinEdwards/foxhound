import { pagePathname } from "~/lib/nav/paths";

/** Where a sign-in lands when nothing named a destination. */
export const DEFAULT_NEXT_PATH = "/console";

/**
 * /login's flag for a signed-in person who must sign in again
 * (signInAgainIfStale).
 */
export const REAUTH_PARAM = "reauth";

/**
 * /login for a signed-out request, with next= naming the page it asked for, so signing in goes on to it (a link
 * from an email or the Stripe app). A client navigation's .data suffix and React Router's _routes are not part of
 * the page; the default landing needs no next=.
 */
export function loginRedirectPath(url: URL): string {
  const search = new URLSearchParams(url.search);
  search.delete("_routes");
  const query = search.toString();
  const page = pagePathname(url.pathname) + (query ? `?${query}` : "");
  return page === DEFAULT_NEXT_PATH ? "/login" : `/login?next=${encodeURIComponent(page)}`;
}
