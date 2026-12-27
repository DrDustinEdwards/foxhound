import { getDb } from "~/db";
import { RATE_LIMIT_OAUTH_REVOKE } from "~/lib/http/rate-limit-buckets";
import { isIpWithinRateLimit } from "~/lib/http/rate-limit";
import { oauthPostAction, oauthPostOnly, parseOAuthBody } from "~/lib/oauth/provider.server";
import { revokeOAuthToken } from "~/lib/oauth/token.server";

// RFC 7009: always 200, so the endpoint never says whether a token was real.
export const action = oauthPostAction(async (env, request) => {
  if (!(await isIpWithinRateLimit(env, request, "oauth-revoke", RATE_LIMIT_OAUTH_REVOKE))) {
    return new Response(null, { status: 429 });
  }
  const params = await parseOAuthBody(request);
  await revokeOAuthToken(getDb(env), params?.get("token") ?? null, new Date());
  return new Response(null, { status: 200 });
});

export const loader = oauthPostOnly;
