import { and, eq, isNull } from "drizzle-orm";
import { redirect } from "react-router";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { errorMessage } from "@dustinedwards/site-runtime/log";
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

  const bounce = (reason: string) =>
    redirect(`/connect?error=${reason}`, { headers: { "Set-Cookie": clearOAuthStateCookie() } });

  if (url.searchParams.get("error")) return bounce("denied");
  if (!code) return bounce("no_code");
  const session = await getSession(env, request);
  if (!session) throw redirect("/login");
  const minted = verifyConnectState(state, readOAuthStateCookie(request));
  if (minted?.action !== CONNECT_ACTION || minted.userId !== session.user.id) {
    return bounce("invalid_state");
  }

  const db = getDb(env);
  const active = resolveActiveMembershipFrom(
    await listMemberships(db, session.user.id),
    session.session.activeAccountId ?? null,
  );
  if (!active) return bounce("no_code");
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
    );
    if (plan.kind === "held_elsewhere") return bounce("stripe_account_already_connected");
    if (plan.kind === "not_owner") return bounce("owner_required");
    if (plan.kind === "linked") {
      // Approved again: the new tokens replace the old, which Stripe stopped honoring.
      await db
        .update(stripeConnections)
        .set({
          stripeAccessToken: sealed,
          ...(grant.tokens.publishableKey
            ? { stripePublishableKey: grant.tokens.publishableKey }
            : {}),
        })
        .where(
          and(
            eq(stripeConnections.stripeUserId, grant.stripeUserId),
            eq(stripeConnections.livemode, grant.livemode),
            isNull(stripeConnections.disconnectedAt),
          ),
        );
      return redirect("/console", { headers: { "Set-Cookie": clearOAuthStateCookie() } });
    }
    // The account and mode ride along so /connect can link to the app in that Dashboard, not the live one.
    const where = new URLSearchParams({ installed: "1", stripe: grant.stripeUserId });
    if (!grant.livemode) where.set("test", "1");
    return redirect(`/connect?${where}`, {
      headers: { "Set-Cookie": clearOAuthStateCookie() },
    });
  } catch (err) {
    // Only the message, never the error object: it can carry request context. The message holds no code or token.
    console.error("stripe app install failed:", errorMessage(err));
    return bounce("token_exchange_failed");
  }
}
