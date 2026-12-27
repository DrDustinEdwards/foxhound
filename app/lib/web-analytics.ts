// Written by app/root.tsx, not injected by Cloudflare: pages leave with no-transform so their ETag survives. Written
// out, not built with site-runtime ./csp, to keep that module out of the browser bundle;
// test/web-analytics.test.ts holds these to what it builds.

/** The pinned release with its hash. `r: 1` reports to this site's own /cdn-cgi/rum. */
export const BEACON_SCRIPT = {
  type: "module",
  src: "https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e07294d87301792088814092",
  integrity:
    "sha512-UKNk8GbxkABxKcXYuLkO16EleLGUkcvJWtpSNmExE0Too3ZaFAxTscNWEc1OdAv5/BikHawapSCaiD2XCmp+Bw==",
  crossOrigin: "anonymous",
  "data-cf-beacon":
    '{"version":"2024.11.0","token":"d8d191afd3c34bfbbcb1a808bfab85bf","r":1,"spa":2}',
} as const;

export const AGENT_SEARCH_META = [
  {
    name: "agent:instructions",
    content:
      "Use this search API to find relevant content across this site with keywords or natural-language queries, instead of crawling individual pages. Results are returned in Markdown.",
  },
  { name: "agent:endpoint", content: "https://foxhoundapp.com/.well-known/search?q={query}" },
  { name: "agent:method", content: "GET" },
  {
    name: "agent:documentation",
    content: "https://developers.cloudflare.com/ai-search/how-to/search-for-agents/",
  },
] as const;
