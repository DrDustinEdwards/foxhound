import { readThemeCookie } from "capsomer/theme-server";
import { eq } from "drizzle-orm";
import type { RouterContextProvider } from "react-router";

import { getDb, type Db } from "~/db";
import { accounts } from "~/db/schema";
import { resolveActiveMembership } from "./auth/account";
import { authContext, type AuthContext } from "./auth/context";
import { getSession } from "./auth/session";
import { resolveThemePreference, THEME_COOKIE, type Theme } from "./theme";

// Better Auth's default session cookie name.
const SESSION_COOKIE_MARKER = "session_token";

/** The root, layout and page loaders all ask; read once per request. */
const themeByRequest = new WeakMap<object, Promise<Theme | null>>();

/**
 * The stored accounts.theme over the device cookie; null when neither holds a choice. Under the app shell it costs no
 * database read.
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
  // The demo saves nothing to an account, so a choice made inside it lives in the cookie. With none, a signed-in visitor keeps their own account's theme, never the demo business's.
  if (auth && cookieTheme) return cookieTheme;

  const header = request.headers.get("Cookie") ?? "";
  if (!header.includes(SESSION_COOKIE_MARKER)) {
    return resolveThemePreference({ accountTheme: null, cookieTheme });
  }

  const session = await getSession(env, request);
  if (!session) return resolveThemePreference({ accountTheme: null, cookieTheme });

  // THE ACTIVE ACCOUNT, not the earliest.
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

/** ACTION ONLY: loaders never write. */
export async function setAccountTheme(db: Db, accountId: string, theme: Theme): Promise<void> {
  await db.update(accounts).set({ theme }).where(eq(accounts.id, accountId));
}
