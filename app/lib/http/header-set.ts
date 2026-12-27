// Two places apply this header set: the Worker on every response it makes, and public/_headers for static assets,
// which Cloudflare serves WITHOUT running the Worker; every build writes that file from the same site-registry
// entry, so it cannot drift.

import { TDM_RESERVATION_HEADERS } from "@drdustinedwards/site-helpers/robots";
import { buildSecurityHeaders } from "@dustinedwards/site-runtime/headers";
import { foxhound } from "@dustinedwards/site-runtime/sites";

// The registry entry's deviations: Referrer-Policy strict-origin-when-cross-origin (Better Auth refuses the
// `Origin: null` that no-referrer causes), and passkeys and clipboard-write. The TDMRep header reserves training
// rights as /ai.txt says.
export const SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  ...buildSecurityHeaders({ site: foxhound }),
  ...TDM_RESERVATION_HEADERS,
});
