import { readThemeCookie } from "capsomer/theme-server";
import { eq } from "drizzle-orm";
import type { RouterContextProvider } from "react-router";

import { getDb, type Db } from "~/db";
import { accounts } from "~/db/schema";
import { resolveActiveMembership } from "./auth/account";
import { authContext, type AuthContext } from "./auth/context";
import { getSession } from "./auth/session";
import { resolveThemePreference, THEME_COOKIE, type Theme } from "./theme";

// Better Auth's default session cookie is `better-auth.session_token` (no cookiePrefix is
// configured in auth/options.ts).
const SESSION_COOKIE_MARKER = "session_token";

/** One answer per request: the root, the layout and the page loaders all ask, and each asking used to repeat the session read. */
const themeByRequest = new WeakMap<object, Promise<Theme | null>>();

/**
 * The theme this request should render under, preferring the merchant's stored accounts.theme over
 * the device cookie; null when neither holds a choice, so the page is written in the default. Under the app shell the signed-in account is already resolved (authContext),
 * and its theme came with the membership read, so this costs no database trip; elsewhere the
 * session and account reads only happen for requests that could actually have a stored preference.
 * Worked out once per request. The matching write is setAccountTheme below, which must be called
 * from an action, never a loader.
 */
export function resolveThemeForRequest(
  env: Env,
  request: Request,
  context: Readonly<RouterContextProvider>,
): Promise<Theme | null> {
  let theme = themeByRequest.get(context);
  if (!theme) {
    theme = readTheme(env, request, context);
    themeByRequest.set(context, theme);
  }
  return theme;
}

async function readTheme(
  env: Env,
  request: Request,
  context: Readonly<RouterContextProvider>,
): Promise<Theme | null> {
  const cookieTheme = readThemeCookie(request, THEME_COOKIE);

  const auth = resolvedAuth(context);
  if (auth && !auth.isDemo) {
    return resolveThemePreference({ accountTheme: auth.membership.theme, cookieTheme });
  }
  // The demo saves nothing to an account, so a choice made inside it lives in the cookie and wins there. With none, a signed-in visitor keeps their own account's theme, never the demo business's: the session path below.
  if (auth && cookieTheme) return cookieTheme;

  const header = request.headers.get("Cookie") ?? "";
  if (!header.includes(SESSION_COOKIE_MARKER)) {
    return resolveThemePreference({ accountTheme: null, cookieTheme });
  }

  const session = await getSession(env, request);
  if (!session) return resolveThemePreference({ accountTheme: null, cookieTheme });

  // THE ACTIVE ACCOUNT, not the earliest. Its theme comes with the membership.
  const membership = await resolveActiveMembership(
    getDb(env),
    session.user.id,
    session.session.activeAccountId ?? null,
  );
  return resolveThemePreference({ accountTheme: membership?.theme ?? null, cookieTheme });
}

/** The app shell's resolved caller, or null outside it (authContext has no default, so get() throws when unset). */
function resolvedAuth(context: Readonly<RouterContextProvider>): AuthContext | null {
  try {
    return context.get(authContext);
  } catch {
    return null;
  }
}

/** Persist a merchant's theme to their account so it follows them across devices. ACTION ONLY: loaders never write. */
export async function setAccountTheme(db: Db, accountId: string, theme: Theme): Promise<void> {
  await db.update(accounts).set({ theme }).where(eq(accounts.id, accountId));
}
