// GET /admin/access-drift: the admin list, each address hashed with a fresh salt, for the daily access-drift job.
// Not under the admin shell, since the job's Access service token names no person: adminListResponse answers only a
// verified service token and 404s everyone else. Outside app/routes/admin/, which test/admin-route-guard.test.ts
// keeps for the shell's pages.
import { adminEmails } from "@dustinedwards/site-runtime/access";
import { adminListResponse } from "@dustinedwards/site-runtime/access-drift";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import type { Route } from "./+types/access-drift";

export function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  return adminListResponse(request, env, { admins: adminEmails(env) });
}
