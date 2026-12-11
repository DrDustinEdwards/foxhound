import { getDb } from "~/db";
import { resolveActiveMembership } from "~/lib/auth/account";
import { getSession } from "~/lib/auth/session";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { refusePost } from "~/lib/http/account-post";
import { setAccountTheme } from "~/lib/theme.server";
import { themeAction } from "capsomer/theme-server";

import type { Route } from "./+types/theme";

// Persist an authenticated merchant's theme to accounts.theme so it follows them across devices. ACTION ONLY: loaders must not mutate, and React Router answers a GET with 400 when a route exports no loader.
// Capsomer's themeAction reads the choice, answers 204 to a fetch and 303 to a form, and writes no cookie: a signed-in merchant's choice lives on the account. The toggle calls this fire-and-forget, so a failed write never rolls back what the merchant sees; the next request reconciles from the DB.
export async function action({ request, context }: Route.ActionArgs) {
  const refused = refusePost(request, { demo: true });
  if (refused) return refused;

  const { env } = context.get(cloudflareContext);

  const session = await getSession(env, request);
  if (!session) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const db = getDb(env);
  // THE ACTIVE ACCOUNT, as the read in lib/theme.server.ts uses, or a merchant who had switched would change a row they are not looking at.
  const membership = await resolveActiveMembership(
    db,
    session.user.id,
    session.session.activeAccountId ?? null,
  );
  if (!membership) {
    return Response.json({ error: "no_account" }, { status: 404 });
  }

  return themeAction(request, {
    cookie: false,
    save: (theme) => setAccountTheme(db, membership.accountId, theme),
  });
}
