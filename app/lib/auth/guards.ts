import { data, type MiddlewareFunction, redirect } from "react-router";

import { getDb } from "~/db";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import { DEMO_MEMBER_EMAIL, DEMO_READ_ONLY_MESSAGE } from "~/lib/demo/constants";
import {
  activeDemoBusiness,
  demoBlocksMethod,
  demoFallbackPath,
  findDemoBusiness,
  hasDemoCookie,
  resolveDemoMemberships,
} from "~/lib/demo/session";

import {
  clearImpersonationCookieHeader,
  hasImpersonationCookie,
  IMPERSONATION_READ_ONLY_MESSAGE,
  resolveImpersonation,
} from "~/lib/admin/impersonation.server";

import { pagePathname } from "~/lib/nav/paths";

import { listMemberships, resolveActiveMembershipFrom } from "./account";
import { authContext } from "./context";
import { isAdminEmail } from "@dustinedwards/site-runtime/access";
import { getSession } from "./session";

/** /admin always resolves from the real session, never the demo cookie. */
export function isAdminPath(pathname: string): boolean {
  const page = pagePathname(pathname);
  return page === "/admin" || page.startsWith("/admin/");
}

/** Whether the demo cookie wins over the session for this request. */
export function resolvesToDemo(
  hasSession: boolean,
  demoCookiePresent: boolean,
  pathname: string,
): boolean {
  if (!demoCookiePresent) return false;
  if (!hasSession) return true; // anonymous demo visitor: unchanged, always demo
  return !isAdminPath(pathname); // signed-in: demo wins everywhere except /admin
}

/**
 * App-shell guard: every authenticated route requires a session and a resolved
 * account, OR a valid read-only demo view. On success, publishes the caller's
 * identity + membership + admin flag on authContext for downstream
 * loaders/actions.
 */
export const appShellMiddleware: MiddlewareFunction<Response> = async (args, next) => {
  const { request, context } = args;
  if (!hasImpersonationCookie(request)) return resolveSessionOrDemo(args, next);

  // An admin viewing a merchant ("View as merchant", app/lib/admin/
  // impersonation.server.ts). READ-ONLY FIRST: the cookie alone refuses every
  // non-GET/HEAD with 405, before any session, membership or database work, the
  // demo firewall's rule and its demoBlocksMethod.
  if (demoBlocksMethod(request.method)) {
    throw data(IMPERSONATION_READ_ONLY_MESSAGE, { status: 405 });
  }

  // The account is never read from the cookie: the cookie is an opaque token,
  // and the account comes from its server-side row, honored only while that row
  // is open and unexpired AND its admin passes Cloudflare Access on this very
  // request. Anything else falls through to the caller's own session or demo,
  // and the dead cookie is cleared on the way out.
  const { env } = context.get(cloudflareContext);
  const view = await resolveImpersonation(env, getDb(env), request, new Date());
  if (view) {
    context.set(authContext, {
      userId: view.userId,
      userName: view.userName,
      email: view.email,
      membership: view.membership,
      memberships: [view.membership],
      activeAccountId: view.membership.accountId,
      isAdmin: false,
      isDemo: false,
      demoSignedIn: false,
      viewingAs: { adminEmail: view.adminEmail },
    });
    return next();
  }

  try {
    const response = await resolveSessionOrDemo(args, next);
    response?.headers.append("Set-Cookie", clearImpersonationCookieHeader());
    return response;
  } catch (thrown) {
    if (thrown instanceof Response)
      thrown.headers.append("Set-Cookie", clearImpersonationCookieHeader());
    throw thrown;
  }
};

const resolveSessionOrDemo: MiddlewareFunction<Response> = async ({ request, context }, next) => {
  const { env } = context.get(cloudflareContext);
  const pathname = new URL(request.url).pathname;
  // A demo write is refused before any session or database work: with the
  // cookie on a non-admin path the demo wins whether or not a session exists.
  if (hasDemoCookie(request) && !isAdminPath(pathname) && demoBlocksMethod(request.method)) {
    throw data(DEMO_READ_ONLY_MESSAGE, { status: 405 });
  }
  const session = await getSession(env, request);
  const useDemo = resolvesToDemo(Boolean(session), hasDemoCookie(request), pathname);

  if (session && !useDemo) {
    // The ONE chokepoint that turns a session into an account for the whole app
    // shell: every loader and action, the money routes included, acts on the
    // account decided here, so the marker is read HERE and nowhere else.
    const db = getDb(env);
    const memberships = await listMemberships(db, session.user.id);
    const membership = resolveActiveMembershipFrom(
      memberships,
      session.session.activeAccountId ?? null,
    );
    if (!membership) throw redirect("/connect");

    context.set(authContext, {
      userId: session.user.id,
      userName: session.user.name,
      email: session.user.email,
      membership,
      memberships,
      activeAccountId: membership.accountId,
      isAdmin: isAdminEmail(env, session.user.email),
      isDemo: false,
      demoSignedIn: false,
    });
    return next();
  }

  if (useDemo) {
    // The anonymous demo on an /admin path, which the early check above skips.
    // Thrown via data() so the ErrorBoundary shows the message, not the bare
    // "Method Not Allowed" reason phrase.
    if (demoBlocksMethod(request.method)) {
      throw data(DEMO_READ_ONLY_MESSAGE, { status: 405 });
    }
    const memberships = await resolveDemoMemberships(getDb(env));
    const wanted = activeDemoBusiness(request).accountId;
    const membership = memberships.find((m) => m.accountId === wanted) ?? memberships[0];
    const business = membership ? findDemoBusiness(membership.accountId) : null;
    if (!membership || !business) {
      // Demo not seeded yet: a signed-in caller goes to their own dashboard,
      // an anonymous visitor to /demos.
      throw redirect(demoFallbackPath(Boolean(session)));
    }
    context.set(authContext, {
      userId: business.memberUserId,
      userName: business.name,
      email: DEMO_MEMBER_EMAIL,
      membership,
      memberships,
      activeAccountId: membership.accountId,
      isAdmin: false,
      isDemo: true,
      demoSignedIn: Boolean(session),
    });
    return next();
  }

  throw redirect("/login");
};
