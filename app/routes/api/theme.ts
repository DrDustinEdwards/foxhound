import { getDb } from "~/db";
import { resolveActiveMembership } from "~/lib/auth/account";
import { signedInPost } from "~/lib/http/account-post";
import { setAccountTheme } from "~/lib/theme.server";
import { themeAction } from "capsomer/theme-server";

import type { Route } from "./+types/theme";

// Capsomer's themeAction writes no cookie: a signed-in merchant's choice lives on the account. The toggle is fire-and-forget; the next request reconciles from the DB.
export async function action({ request, context }: Route.ActionArgs) {
  const post = await signedInPost(request, context);
  if (post instanceof Response) return post;
  const { env, session } = post;

  const db = getDb(env);
  // THE ACTIVE ACCOUNT, as lib/theme.server.ts reads, or a switched merchant would change a row they are not looking at.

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
