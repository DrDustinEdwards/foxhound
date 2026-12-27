import { refuseCrossSite } from "@dustinedwards/site-runtime/origin";
import { redirect } from "react-router";

import { getBetterAuth } from "~/lib/auth";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import type { Route } from "./+types/logout";

// POST only (CSRF-safe).
export async function action({ request, context }: Route.ActionArgs) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  const { env } = context.get(cloudflareContext);
  const res = await (
    await getBetterAuth(env)
  ).api.signOut({
    headers: request.headers,
    asResponse: true,
  });

  // Better Auth's /sign-out clears the session cookies and sends Clear-Site-Data; both go onto the redirect.
  const headers = new Headers(res.headers);
  headers.delete("Content-Type");
  headers.delete("Content-Length");
  return redirect("/login", { headers });
}

export function loader() {
  return redirect("/login");
}
