import { getBetterAuth } from "~/lib/auth";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import type { Route } from "./+types/google-callback";

// Google's redirect is forwarded to the Better Auth handler under its internal callback path, keeping the query and the CSRF state cookie.
export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const url = new URL(request.url);
  url.pathname = "/api/auth/callback/google";
  return (await getBetterAuth(env)).handler(new Request(url, request));
}
