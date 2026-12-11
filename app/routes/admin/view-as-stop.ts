// GET /admin/view-as/stop: the Stop in the app's "Viewing as" banner. Ends the open view, clears the cookie, and returns the admin to that merchant's page.
import { redirect } from "react-router";

import { getDb } from "~/db";
import { adminContext } from "~/lib/admin/context";
import {
  clearImpersonationCookieHeader,
  stopImpersonation,
} from "~/lib/admin/impersonation.server";
import { MERCHANTS_PATH } from "~/lib/admin/merchants";
import { merchantHref } from "~/lib/admin/page";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import type { Route } from "./+types/view-as-stop";

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const admin = context.get(adminContext);
  const stopped = await stopImpersonation(getDb(env), request, admin.email, new Date());
  return redirect(stopped ? merchantHref(stopped.accountId) : MERCHANTS_PATH, {
    headers: { "Set-Cookie": clearImpersonationCookieHeader() },
  });
}
