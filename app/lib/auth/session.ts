import { sessionLookup } from "@dustinedwards/site-runtime/sign-in";
import { getBetterAuth } from "./auth.server";

/** The Better Auth session on a request's cookies, or null when there is no valid one. */
export async function getSession(env: Env, request: Request) {
  return (await getBetterAuth(env)).api.getSession(sessionLookup(request));
}
