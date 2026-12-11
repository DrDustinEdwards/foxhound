import { redirect } from "react-router";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { errorMessage } from "@dustinedwards/site-runtime/log";
import { and, eq, isNull } from "drizzle-orm";
import { getDb, stripeConnections } from "~/db";
import { getSession, listMemberships, MEMBER_ROLE, resolveActiveMembershipFrom } from "~/lib/auth";
import { requestLink } from "~/lib/stripe-app/link.server";
import { exchangeAppCode, sealTokens } from "~/lib/stripe-app/tokens.server";
import { CONNECT_ACTION, verifyConnectState } from "~/lib/stripe/connect-state";
import { clearOAuthStateCookie, readOAuthStateCookie } from "~/lib/stripe/state-cookie";

import type { Route } from "./+types/installed";

// /stripe-app/installed: where Stripe sends the browser after a person approves Foxhound's Stripe App (the app's
// allowed_redirect_uris). It carries a one-time code and the state /connect minted. The state must match the
// HttpOnly cookie and name the signed-in owner, so a code can only be finished by the person and browser that started
// the install; an install started on Stripe's own pages has no state and is sent back to /connect to begin there.
// The code is exchanged for the install's tokens, which are recorded with the person's ask to link (requestLink).
// Nothing is attached yet: the merchant confirms in the app in Stripe (app/lib/stripe-app/link.server.ts).
export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  // Every way out of here ends the install attempt, so each one clears the state cookie.
  const leave = (path: string) =>
    redirect(path, { headers: { "Set-Cookie": clearOAuthStateCookie() } });
  const bounce = (reason: string) => leave(`/connect?error=${reason}`);

  if (url.searchParams.get("error")) return bounce("denied");
  if (!code) return bounce("no_code");
  const session = await getSession(env, request);
  if (!session) throw redirect("/login");
  const minted = verifyConnectState(state, readOAuthStateCookie(request));
  if (minted?.action !== CONNECT_ACTION || minted.userId !== session.user.id) {
    return bounce("invalid_state");
  }

  const db = getDb(env);
  const memberships = await listMemberships(db, session.user.id);
  const active = resolveActiveMembershipFrom(memberships, session.session.activeAccountId ?? null);
  if (!active) return bounce("no_account");
  if (active.role !== MEMBER_ROLE.OWNER) return bounce("owner_required");

  try {
    const grant = await exchangeAppCode(env, code);
    const sealed = await sealTokens(env, grant.tokens);
    const install = { stripeAccountId: grant.stripeUserId, livemode: grant.livemode };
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
      const renewed = await db
        .update(stripeConnections)
        .set({
          stripeAccessToken: sealed,
          ...(grant.tokens.publishableKey
            ? { stripePublishableKey: grant.tokens.publishableKey }
            : {}),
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
    const where = new URLSearchParams({ installed: "1", stripe: grant.stripeUserId });
    if (!grant.livemode) where.set("test", "1");
    return leave(`/connect?${where}`);
  } catch (err) {
    // Only the message, never the error object: it can carry request context. The message holds no code or token.
    console.error("stripe app install failed:", errorMessage(err));
    return bounce("token_exchange_failed");
  }
}
