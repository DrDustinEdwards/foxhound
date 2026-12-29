/** A link to Foxhound that says which browser's extension sent the reader (app/lib/signup-source.ts). One build serves Chrome and Edge. */
export function siteLink(path: string): string {
  const browser = navigator.userAgent.includes("Edg/")
    ? "edge"
    : navigator.userAgent.includes("Firefox/")
      ? "firefox"
      : "chrome";
  return `https://foxhoundapp.com${path}?via=${browser}-extension`;
}
