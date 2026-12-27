import { redirect } from "react-router";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { getSession } from "~/lib/auth/session";
import { clearDemoCookieHeader, demoFallbackPath } from "~/lib/demo/session";

import type { Route } from "./+types/exit";

// Leave the read-only demo, to /console with a real session, else /demos. A GET on purpose: the app shell blocks non-GET in demo mode, and clearing this cookie carries no CSRF risk.
export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const session = await getSession(env, request);
  return redirect(demoFallbackPath(Boolean(session)), {
    headers: { "Set-Cookie": clearDemoCookieHeader() },
  });
}
