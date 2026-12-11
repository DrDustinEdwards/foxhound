// The paths that splash. Capsomer's shouldShowRouteSplash (capsomer/behavior/route-splash) decides when (a plain
// navigation, never the revalidation after a post, so a money action never blanks the page); this is only the
// app's own set.

/** `/recovery/payments/:id` and nothing else under that prefix: export.csv is a file, not a page. */
const PAYMENT_DETAIL_PATH = /^\/recovery\/payments\/(?!export\.csv$)[^/]+$/;

const SPLASH_PATHS: ReadonlySet<string> = new Set([
  "/recovery/dashboard",
  "/recovery/payments",
  "/recovery/sequence",
  "/settings",
]);

/** Capsomer passes the path with a trailing slash already removed. */
export function isSplashPath(pathname: string): boolean {
  return SPLASH_PATHS.has(pathname) || PAYMENT_DETAIL_PATH.test(pathname);
}
