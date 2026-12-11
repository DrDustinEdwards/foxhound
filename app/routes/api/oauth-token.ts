import { getDb } from "~/db";
import { RATE_LIMIT_OAUTH_TOKEN } from "~/lib/http/rate-limit-buckets";
import { isIpWithinRateLimit } from "~/lib/http/rate-limit";
import {
  oauthPostAction,
  oauthPostOnly,
  oauthResponse,
  parseOAuthBody,
} from "~/lib/oauth/provider.server";
import { exchangeToken } from "~/lib/oauth/token.server";

// POST /api/oauth/token: the authorization-code and refresh-token grants. The work is in app/lib/oauth/token.server.ts. RATE LIMIT: 30 a minute per IP, failing open like every other caller. ACTION ONLY: a GET gets 405.
export const action = oauthPostAction(async (env, request) => {
  if (!(await isIpWithinRateLimit(env, request, "oauth-token", RATE_LIMIT_OAUTH_TOKEN))) {
    return oauthResponse({
      status: 429,
      body: { error: "server_error", error_description: "Too many requests" },
    });
  }
  const params = await parseOAuthBody(request);
  if (!params) {
    return oauthResponse({
      status: 400,
      body: { error: "invalid_request", error_description: "Unsupported content-type" },
    });
  }
  return oauthResponse(await exchangeToken(getDb(env), params, new Date()));
});

export const loader = oauthPostOnly;
