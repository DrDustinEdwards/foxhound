import { redirect } from "react-router";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { errorMessage } from "@dustinedwards/site-runtime/log";
import { and, eq, isNull } from "drizzle-orm";
import { getDb, stripeConnections } from "~/db";
import { getSession, listMemberships, MEMBER_ROLE, resolveActiveMembershipFrom } from "~/lib/auth";
import type { Membership } from "~/lib/auth/account";
import { HELD_INSTALL_PATH } from "~/lib/auth/next-path";
import {
  clearHeldInstallCookie,
  hasHeldInstall,
  holdInstall,
  takeHeldInstall,
} from "~/lib/stripe-app/held-install.server";
import { requestLink, type AppInstall } from "~/lib/stripe-app/link.server";
import { exchangeAppCode, openTokens, sealTokens } from "~/lib/stripe-app/tokens.server";
import { CONNECT_ACTION, verifyConnectState } from "~/lib/stripe/connect-state";
import { clearOAuthStateCookie, readOAuthStateCookie } from "~/lib/stripe/state-cookie";

import type { Route } from "./+types/installed";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;

// /stripe-app/installed: where Stripe sends the browser after a person approves Foxhound's Stripe App (the app's
// allowed_redirect_uris), with a one-time code. The code is exchanged for the install's tokens, which are recorded as
// the signed-in person's ask to link (requestLink); nothing is attached until the merchant confirms in the app in
// Stripe as that person (app/lib/stripe-app/link.server.ts).
// - A state (/connect minted it) must match the HttpOnly cookie and name the signed-in owner, as before.
// - No state (an install that did not start on /connect): the code is exchanged and becomes the signed-in person's ask.
// - Nobody signed in: the code is exchanged and held for this browser (held-install.server.ts) until someone signs in
//   or signs up here and comes back to this address, which then takes it as theirs.
export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  if (url.searchParams.get("error")) return bounce("denied");
  const session = await getSession(env, request);

  if (!code) {
    if (session && hasHeldInstall(request)) {
      const held = await takeHeldInstall(env, request);
      if (!held) return bounce("install_expired");
      const publishableKey = await openTokens(env, held.stripeToken).then(
        (tokens) => tokens.publishableKey,
        () => undefined,
      );
      return withoutState(env, session, held.install, held.stripeToken, publishableKey);
    }
    return bounce("no_code");
  }

  let grant: Awaited<ReturnType<typeof exchangeAppCode>>;
  let sealed: string;
  if (session && state !== null) {
    // Started on /connect: the state and the owner are checked before the code is spent.
    const minted = verifyConnectState(state, readOAuthStateCookie(request));
    if (minted?.action !== CONNECT_ACTION || minted.userId !== session.user.id) {
      return bounce("invalid_state");
    }
    const memberships = await listMemberships(getDb(env), session.user.id);
    const active = resolveActiveMembershipFrom(
      memberships,
      session.session.activeAccountId ?? null,
    );
    if (!active) return bounce("no_account");
    if (active.role !== MEMBER_ROLE.OWNER) return bounce("owner_required");
    try {
      grant = await exchangeAppCode(env, code);
      sealed = await sealTokens(env, grant.tokens);
    } catch (err) {
      return exchangeFailed(err);
    }
    const install = { stripeAccountId: grant.stripeUserId, livemode: grant.livemode };
    return askToLink(env, session, memberships, install, sealed, grant.tokens.publishableKey);
  }

  try {
    grant = await exchangeAppCode(env, code);
    sealed = await sealTokens(env, grant.tokens);
  } catch (err) {
    return exchangeFailed(err);
  }
  const install = { stripeAccountId: grant.stripeUserId, livemode: grant.livemode };
  if (!session) {
    return leave(
      `/login?next=${encodeURIComponent(HELD_INSTALL_PATH)}`,
      await holdInstall(env, install, sealed),
    );
  }
  return withoutState(env, session, install, sealed, grant.tokens.publishableKey);
}

/** An exchanged install with no /connect state behind it, for the signed-in person. A live install needs an account
 *  they own; with none yet it is held while they name one on /connect, which sends them back here. */
async function withoutState(
  env: Env,
  session: Session,
  install: AppInstall,
  sealed: string,
  publishableKey: string | undefined,
): Promise<Response> {
  const memberships = await listMemberships(getDb(env), session.user.id);
  const active = resolveActiveMembershipFrom(memberships, session.session.activeAccountId ?? null);
  if (install.livemode && !active) {
    return leave("/connect", await holdInstall(env, install, sealed));
  }
  if (install.livemode && active?.role !== MEMBER_ROLE.OWNER) return bounce("owner_required");
  return askToLink(env, session, memberships, install, sealed, publishableKey);
}

/** Record the person's ask to link the install, or renew the tokens of an install already linked to them. */
async function askToLink(
  env: Env,
  session: Session,
  memberships: Membership[],
  install: AppInstall,
  sealed: string,
  publishableKey: string | undefined,
): Promise<Response> {
  const plan = await requestLink(
    env,
    session.user.id,
    session.session.activeAccountId ?? null,
    install,
    sealed,
    session.session.id,
    memberships,
  );
  if (plan.kind === "held_elsewhere") return bounce("stripe_account_already_connected");
  if (plan.kind === "test_account") return bounce("test_account");
  if (plan.kind === "linked") {
    // The account holding the connection may not be the active one, so ownership is asked of it.
    const holder = memberships.find((m) => m.accountId === plan.accountId);
    if (holder?.role !== MEMBER_ROLE.OWNER) return bounce("owner_required");
    // Approved again: the new tokens replace the old, which Stripe stopped honoring. Only an app connection holds
    // app tokens; a Connect one keeps its own token, which these would break.
    const renewed = await getDb(env)
      .update(stripeConnections)
      .set({
        stripeAccessToken: sealed,
        ...(publishableKey ? { stripePublishableKey: publishableKey } : {}),
      })
      .where(
        and(
          eq(stripeConnections.id, plan.connectionId),
          eq(stripeConnections.kind, "app"),
          isNull(stripeConnections.disconnectedAt),
        ),
      )
      .returning({ id: stripeConnections.id });
    return renewed.length > 0 ? leave("/console") : bounce("already_connected");
  }
  // The account and mode ride along so /connect can link to the app in that Dashboard, not the live one.
  const where = new URLSearchParams({ installed: "1", stripe: install.stripeAccountId });
  if (!install.livemode) where.set("test", "1");
  return leave(`/connect?${where}`);
}

function exchangeFailed(err: unknown): Response {
  // Only the message, never the error object: it can carry request context. The message holds no code or token.
  console.error("stripe app install failed:", errorMessage(err));
  return bounce("token_exchange_failed");
}

/** Every way out of here ends the install attempt, so each clears the state cookie, and the held-install cookie unless
 *  this way out holds the install (`held` is that cookie). */
function leave(path: string, held?: string): Response {
  const headers = new Headers();
  headers.append("Set-Cookie", clearOAuthStateCookie());
  headers.append("Set-Cookie", held ?? clearHeldInstallCookie());
  return redirect(path, { headers });
}

const bounce = (reason: string) => leave(`/connect?error=${reason}`);
