import { data, redirect } from "react-router";

import { appOrigin } from "~/lib/app-origin";
import { isOwner } from "~/lib/auth";
import { isCanceled } from "~/lib/auth/account";
import { accountScope } from "~/lib/auth/context";
import {
  authorizeAddress,
  canConnect,
  connectTool,
  isOAuthTool,
} from "~/lib/integrations/oauth.server";
import {
  clearOAuthStateCookie,
  readOAuthStateCookie,
  setOAuthStateCookie,
} from "~/lib/stripe/state-cookie";

import type { Route } from "./+types/integrations-connect";

// /settings/integrations/:tool sends the owner to Slack or Intercom to approve Foxhound, and :tool/callback is where
// they come back. The state names the account it was started for and must match this browser's cookie, so a code
// someone else obtained, or one started for another account, connects nothing.

const STATE_COOKIE = "__Host-fh_tool_state";

export async function loader({ request, context, params }: Route.LoaderArgs) {
  const { env, auth, db, accountId } = accountScope(context);
  const { tool } = params;
  if (!isOAuthTool(tool) || !canConnect(env, tool)) throw data(null, { status: 404 });

  const back = (outcome: string) =>
    redirect(`/settings/integrations?${new URLSearchParams({ tool, outcome })}`, {
      headers: { "Set-Cookie": clearOAuthStateCookie(STATE_COOKIE) },
    });
  // These are reads by method, so the demo's and an admin's view's refusal of writes does not cover them.
  if (auth.isDemo || auth.viewingAs || !isOwner(auth.membership)) return back("owner");
  if (await isCanceled(db, accountId)) return back("closed");

  const origin = appOrigin(env);
  const query = new URL(request.url).searchParams;
  if (params.step === undefined) {
    const state = `${accountId}.${crypto.randomUUID()}`;
    return redirect(authorizeAddress(env, tool, origin, state, query.get("region")), {
      headers: { "Set-Cookie": setOAuthStateCookie(state, STATE_COOKIE) },
    });
  }
  if (params.step !== "callback") throw data(null, { status: 404 });

  const state = query.get("state");
  if (!state || state !== readOAuthStateCookie(request, STATE_COOKIE)) return back("expired");
  if (state.split(".")[0] !== accountId) return back("switched");
  const code = query.get("code");
  if (!code) return back("canceled");
  return back(await connectTool(env, db, { accountId, tool, origin, code }));
}
