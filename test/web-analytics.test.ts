import { cloudflareBeaconPinned, searchForAgentsMeta } from "@dustinedwards/site-runtime/csp";
import { expect, it } from "vitest";

import { SITE_ORIGIN } from "~/lib/seo/jsonld";
import { AGENT_SEARCH_META, BEACON_SCRIPT } from "~/lib/web-analytics";

// app/lib/web-analytics.ts writes these out to keep site-runtime ./csp out of the browser's bundle.
it("the page's beacon tag and search lines are the ones site-runtime builds", () => {
  const { token } = JSON.parse(BEACON_SCRIPT["data-cf-beacon"]) as { token: string };
  const pinned = cloudflareBeaconPinned(token);
  expect({ ...BEACON_SCRIPT, "data-cf-beacon": "" }).toEqual({ ...pinned, "data-cf-beacon": "" });
  // The report goes to this site's own /cdn-cgi/rum, the only place a zone Cloudflare manages is counted.
  expect(JSON.parse(BEACON_SCRIPT["data-cf-beacon"])).toMatchObject({ r: 1 });
  expect(AGENT_SEARCH_META).toEqual(searchForAgentsMeta(SITE_ORIGIN));
});
