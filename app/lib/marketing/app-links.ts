/** Public links that need or start a session (the demo entries set the cookie). robots.txt keeps crawlers off them
 *  and a link to one says `rel="nofollow"`. */
const APP_PREFIXES = ["/demos/", "/recovery/", "/disputes/", "/intelligence/"];
const APP_PATHS = new Set(["/connect", "/audit/dashboard"]);

export function appLinkRel(path: string): "nofollow" | undefined {
  const bare = path.split(/[?#]/)[0] ?? path;
  return APP_PATHS.has(bare) || APP_PREFIXES.some((prefix) => bare.startsWith(prefix))
    ? "nofollow"
    : undefined;
}
