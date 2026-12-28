import { safeReturnPath } from "~/lib/auth/active-account";
import { findDemoBusiness, setActiveDemoAccountCookieHeader } from "~/lib/demo/session";

import type { Route } from "./+types/demo-switch-account";
import { readAccountId, refusePost } from "~/lib/http/account-post";

// The id must be one of DEMO_BUSINESSES. Not a save: it sets a cookie and touches no row, so the demo stays read-only. Outside the app shell because the demo guard there refuses every POST.
export async function action({ request }: Route.ActionArgs) {
  const refused = refusePost(request);
  if (refused) return refused;
  const business = findDemoBusiness(await readAccountId(request));
  if (!business) {
    return Response.json({ error: "Invalid demo account" }, { status: 400 });
  }
  return new Response(safeReturnPath(request.headers.get("referer"), request.url), {
    headers: { "Set-Cookie": setActiveDemoAccountCookieHeader(business) },
  });
}
