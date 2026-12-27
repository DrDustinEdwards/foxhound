import { useMatches, useRouteLoaderData } from "react-router";

import type { loader as marketingLoader } from "~/layouts/marketing";

/**
 * HYDRATION IS OPT-IN BY ROUTE (`handle = { hydrate: true }`). A signed-in visitor on a marketing page hydrates
 * too: their header's switcher and Sign out are React's, and their pages are never edge-cached.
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
 * A page drawn for one reader (`handle = { privatePage: true }`, beside each PRIVATE_PAGE_HEADERS) carries no Web
 * Analytics beacon and no Search for Agents lines.
 */
export function usePrivatePage(): boolean {
  return useMatches().some(
    (match) => (match.handle as { privatePage?: boolean } | undefined)?.privatePage === true,
  );
}
