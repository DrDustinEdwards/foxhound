/** A link to Foxhound that says which browser's extension sent the reader (app/lib/signup-source.ts). One build serves Chrome and Edge. */
export function siteLink(path: string): string {
  const source = navigator.userAgent.includes("Edg/") ? "edge-extension" : "chrome-extension";
  return `https://foxhoundapp.com${path}?via=${source}`;
}
