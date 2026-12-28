import { redirect } from "react-router";

import { getDb } from "~/db";
import { setSessionActiveAccount, safeReturnPath } from "~/lib/auth/active-account";
import { findActiveMembership } from "~/lib/auth/account";
import { readAccountId, signedInPost } from "~/lib/http/account-post";

import type { Route } from "./+types/account-switch";

// ACTION ONLY: loaders must not mutate.
export async function action({ request, context }: Route.ActionArgs) {
  const post = await signedInPost(request, context);
  if (post instanceof Response) return post;
  const { env, session } = post;

  const accountId = await readAccountId(request);
  if (!accountId) {
    return Response.json({ error: "Missing accountId" }, { status: 400 });
  }

  // A session may only point at an account the caller ACTIVELY holds, or every account-keyed query downstream would honor somebody else's ledger.
  const db = getDb(env);
  const membership = await findActiveMembership(db, session.user.id, accountId);
  if (!membership) {
    return Response.json({ error: "Not a member of this account" }, { status: 403 });
  }

  await setSessionActiveAccount(db, session.session.id, accountId);

  const page = safeReturnPath(request.headers.get("referer"), request.url);
  // A fetch caller loads the page itself.
  if (request.headers.get("content-type")?.includes("application/json")) {
    return new Response(page);
  }

  return redirect(page);
}
