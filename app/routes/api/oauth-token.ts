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

// Rate limit fails open, like every other caller.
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
