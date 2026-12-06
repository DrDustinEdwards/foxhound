import { useMatches, useRouteLoaderData } from "react-router";

import type { loader as marketingLoader } from "~/layouts/marketing";

/**
 * Whether this page sends React to the browser. HYDRATION IS OPT-IN BY ROUTE (`handle = { hydrate:
 * true }`), as on dustinedwards.info. The signed-in app, the admin, the sign-in pages, /connect,
 * the audit flow and the token pages opt in. A signed-in visitor on a marketing page also hydrates:
 * their header carries the business switcher and Sign out, which are React's, and their pages are
 * private and never edge-cached.
 */
export function usePageHydrates(): boolean {
  const matches = useMatches();
  const signedIn =
    useRouteLoaderData<typeof marketingLoader>("layouts/marketing")?.isAuthenticated === true;
  return (
    signedIn ||
    matches.some((match) => (match.handle as { hydrate?: boolean } | undefined)?.hydrate === true)
  );
}

/**
 * Whether this page is drawn for one reader (`handle = { privatePage: true }`, beside each PRIVATE_PAGE_HEADERS): such a
 * page carries no Web Analytics beacon and no Search for Agents lines.
 */
export function usePrivatePage(): boolean {
  return useMatches().some(
    (match) => (match.handle as { privatePage?: boolean } | undefined)?.privatePage === true,
  );
}
