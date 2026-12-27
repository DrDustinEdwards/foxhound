import { PRIVATE_PAGE_HEADERS } from "@dustinedwards/site-runtime/edge-cache";
import { readForm } from "@dustinedwards/site-runtime/body";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import { Alert } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { and, eq, isNull } from "drizzle-orm";
import { data, redirect } from "react-router";

import "capsomer/banner.css";
import "capsomer/button.css";
import "capsomer/panel.css";
// Capsomer's tokens and the amber family (capbase layer), which the panel and the button read.
import "~/site-header.css";

import { AuthHeading } from "~/components/auth-link";
import { ConnectFrame } from "~/components/connect-frame";
import { getDb, stripeConnections } from "~/db";
import {
  getSession,
  isOwner,
  listMemberships,
  resolveActiveMembershipFrom,
  setSessionActiveAccount,
} from "~/lib/auth";
import type { Membership } from "~/lib/auth/account";
import { HELD_INSTALL_PATH } from "~/lib/auth/next-path";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import { isSameOriginPost } from "~/lib/oauth/redirects";
import { SETUP_PATH } from "~/lib/nav/paths";
import { noindexHeader, noindexMeta } from "~/lib/seo/noindex";
import {
  clearHeldInstallCookie,
  hasHeldInstall,
  holdInstall,
  peekHeldInstall,
  takeHeldInstall,
} from "~/lib/stripe-app/held-install.server";
import { appOnboardingUrl } from "~/lib/stripe-app/install";
import type { AppInstall } from "~/lib/stripe-app/claims.server";
import { linkNow, planLink, requestLink } from "~/lib/stripe-app/link.server";
import { readHistory } from "~/lib/webhooks/missed-events.server";
import { exchangeAppCode, openTokens, sealTokens } from "~/lib/stripe-app/tokens.server";
import { CONNECT_ACTION, type ConnectState, verifyConnectState } from "~/lib/stripe/connect-state";
import { clearOAuthStateCookie, readOAuthStateCookie } from "~/lib/stripe/state-cookie";

import type { Route } from "./+types/installed";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;

// /stripe-app/installed: where Stripe sends the browser with a one-time code after a person approves the app. The
// code's tokens are the install's:
// - A state /connect minted for this sign-in, in this browser, for the account still active: the install is attached
//   and they land on /setup (linkNow).
// - Anything else (no state, another sign-in's or browser's, a stale one, nobody signed in): anyone can plant a code
//   with a link, so the install is held for this browser (held-install.server.ts) and this page asks the signed-in
//   person to Link it, a same-origin POST. That records their ask (requestLink), which attaches nothing until the app
//   in Stripe confirms it. A stale state is not refused: the code is spent either way.

export const handle = { privatePage: true };

export const meta = noindexMeta("Link Stripe - Foxhound");

// Drawn for one reader: kept out of caches and Web Analytics (site-runtime PRIVATE_PAGE_HEADERS).
export const headers = () => PRIVATE_PAGE_HEADERS;

export const middleware: Route.MiddlewareFunction[] = [noindexHeader];

const SIGN_IN = `/login?next=${encodeURIComponent(HELD_INSTALL_PATH)}`;

/** `accountName` null is a new test account; `renews` is an account the install already belongs to. */
type Confirm = {
  stripeAccountId: string;
  livemode: boolean;
  email: string;
  accountName: string | null;
  renews: boolean;
};

const EXPIRED_FORM = "This page has expired. Open it again from the link Stripe sent you to.";

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env, ctx } = context.get(cloudflareContext);
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  if (url.searchParams.get("error")) return bounce("denied");
  const session = await getSession(env, request);
  if (!code) return confirmPage(env, request, session);

  // Started on /connect: the state must be the one minted for this person in this browser.
  const minted = session ? verifyConnectState(state, readOAuthStateCookie(request)) : null;
  const startedHere = minted?.action === CONNECT_ACTION && minted.userId === session?.user.id;

  let grant: Awaited<ReturnType<typeof exchangeAppCode>>;
  let sealed: string;
  try {
    grant = await exchangeAppCode(env, code);
    sealed = await sealTokens(env, grant.tokens);
  } catch (err) {
    // Only the message, never the error object: it can carry request context. The message holds no code or token.
    logEvent("stripe_app_install_failed", { error: errorMessage(err) }, { level: "error" });
    return bounce("token_exchange_failed");
  }
  const install = { stripeAccountId: grant.stripeUserId, livemode: grant.livemode };
  if (session && startedHere) {
    return forPerson(env, session, install, sealed, grant.tokens.publishableKey, {
      ...minted,
      // /setup reads the account's history as the person watches; this reads it for one who leaves first.
      linked: () =>
        ctx.waitUntil(readHistory(env, install.stripeAccountId, install.livemode, new Date())),
    });
  }
  return leave(session ? HELD_INSTALL_PATH : SIGN_IN, await holdInstall(env, install, sealed));
}

/** The question for this browser's held install, or where to go instead. An install that cannot be theirs is thrown
 *  away with the refusal. */
async function confirmPage(env: Env, request: Request, session: Session | null) {
  const held = await peekHeldInstall(env, request);
  if (!held) return bounce(hasHeldInstall(request) ? "install_expired" : "install_not_here");
  if (!session) return redirect(SIGN_IN);
  const memberships = await listMemberships(getDb(env), session.user.id);
  const activeAccountId = session.session.activeAccountId ?? null;
  // A live install joins an account; with none yet, the person names one on /connect, which sends them back here.
  if (held.install.livemode && !resolveActiveMembershipFrom(memberships, activeAccountId)) {
    return redirect("/connect");
  }
  const plan = await planLink(env, session.user.id, activeAccountId, held.install, memberships);
  const refusal = refusalOf(plan, memberships);
  if (refusal) {
    await takeHeldInstall(env, request);
    return bounce(refusal);
  }
  const accountName =
    plan.kind === "join"
      ? plan.accountName
      : plan.kind === "linked"
        ? (memberships.find((m) => m.accountId === plan.accountId)?.accountName ?? null)
        : null;
  return data<Confirm>({
    stripeAccountId: held.install.stripeAccountId,
    livemode: held.install.livemode,
    email: session.user.email,
    accountName,
    renews: plan.kind === "linked",
  });
}

/** The person's answer to the page: Link makes the held install their ask, Cancel throws it away. */
export async function action({ request, context }: Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  if (!isSameOriginPost(request)) return data({ error: EXPIRED_FORM }, { status: 403 });
  if (!hasHeldInstall(request)) return bounce("install_not_here");
  const session = await getSession(env, request);
  if (!session) return redirect(SIGN_IN);
  const form = await readForm(request, BODY_MAX_BYTES);
  const held = await takeHeldInstall(env, request);
  if (form.get("intent") === "cancel") return leave("/connect");
  if (!held) return bounce("install_expired");
  const publishableKey = await openTokens(env, held.stripeToken).then(
    (tokens) => tokens.publishableKey,
    () => undefined,
  );
  return forPerson(env, session, held.install, held.stripeToken, publishableKey);
}

// The account holding a linked connection may not be the active one, so ownership is asked of it.
function refusalOf(plan: Awaited<ReturnType<typeof planLink>>, memberships: Membership[]) {
  if (plan.kind === "held_elsewhere") return "stripe_account_already_connected";
  if (plan.kind === "test_account" || plan.kind === "has_stripe") return plan.kind;
  const owns = (accountId: string) => isOwner(memberships.find((m) => m.accountId === accountId));
  if (plan.kind === "not_owner" || (plan.kind === "linked" && !owns(plan.accountId))) {
    return "owner_required";
  }
  return null;
}

/** A live install joins the person's active account, which they must own, or is held while they name one on
 *  /connect. A test install makes or rejoins a test account of their own. With `started` (the state /connect minted
 *  for them) the install is attached; without it, their ask to link it is recorded. An install already linked to them
 *  has its tokens renewed. */
async function forPerson(
  env: Env,
  session: Session,
  install: AppInstall,
  sealed: string,
  publishableKey: string | undefined,
  started?: ConnectState & { linked: () => void },
): Promise<Response> {
  const memberships = await listMemberships(getDb(env), session.user.id);
  const activeAccountId = session.session.activeAccountId ?? null;
  const active = resolveActiveMembershipFrom(memberships, activeAccountId);
  if (install.livemode && !active) {
    return leave("/connect", await holdInstall(env, install, sealed));
  }
  // The active account changed since Connect was pressed: the person is asked which one they meant.
  if (install.livemode && started && started.accountId !== active?.accountId) {
    return leave(HELD_INSTALL_PATH, await holdInstall(env, install, sealed));
  }
  if (install.livemode && !isOwner(active)) return bounce("owner_required");
  const userId = session.user.id;
  const sessionId = session.session.id;
  let plan = started
    ? await planLink(env, userId, activeAccountId, install, memberships)
    : await requestLink(env, userId, activeAccountId, install, sealed, sessionId, memberships);
  const refusal = refusalOf(plan, memberships);
  if (refusal) return bounce(refusal);
  if (started && plan.kind !== "linked") {
    const linked = await linkNow(env, install, {
      userId,
      activeAccountId,
      sessionId,
      stripeToken: sealed,
    });
    if (linked.ok) started.linked();
    else {
      // The plan changed under it: refused now, or their own other tab attached it first and these tokens are newer.
      plan = linked.plan;
      const late = refusalOf(plan, await listMemberships(getDb(env), userId));
      if (late) return bounce(late);
    }
  }
  if (plan.kind === "linked") {
    // Approved again: the new tokens replace the old, which Stripe stopped honoring. A Connect connection keeps its
    // own token, which these would break.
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
    if (renewed.length === 0) return bounce("already_connected");
    if (started) await setSessionActiveAccount(getDb(env), sessionId, plan.accountId);
  }
  if (started) return leave(`${SETUP_PATH}?connected=${started.fromStripe ? "stripe" : "here"}`);
  // Back to the app in that Stripe account and mode, as after any install
  // (docs.stripe.com/stripe-apps/patterns/onboarding-experience), where Confirm finishes a new link.
  return leave(appOnboardingUrl(install.stripeAccountId, install.livemode));
}

/** Every way out clears the state cookie, and the held-install cookie unless `held` is setting it. */
function leave(path: string, held?: string): Response {
  const headers = new Headers();
  headers.append("Set-Cookie", clearOAuthStateCookie());
  headers.append("Set-Cookie", held ?? clearHeldInstallCookie());
  return redirect(path, { headers });
}

const bounce = (reason: string) => leave(`/connect?error=${reason}`);

export default function StripeAppInstalled({ loaderData, actionData }: Route.ComponentProps) {
  const view = loaderData as Confirm;
  const mode = view.livemode ? "live mode" : "test data";
  const joins = view.renews
    ? `It is already linked to your Foxhound account${view.accountName ? ` ${view.accountName}` : ""}. Link renews Foxhound's access to it.`
    : view.accountName
      ? `It joins your Foxhound account ${view.accountName}.`
      : "Foxhound makes a new test account for it, which sends no emails and bills nothing.";
  return (
    <ConnectFrame>
      <AuthHeading
        title="Link This Stripe Account?"
        subtitle={`You're signed in as ${view.email}. Stripe sent this browser an install of Foxhound for Stripe account ${view.stripeAccountId} (${mode}). ${joins}`}
      />
      {actionData?.error ? <Alert tone="crit">{actionData.error}</Alert> : null}
      <p className="fh-small fh-quiet fh-center">
        Link it only if you just installed Foxhound in that Stripe account. If you didn&apos;t,
        cancel: someone else may have sent you their install.
      </p>
      {/* A plain post to this same address: the page needs no script. */}
      <form method="post" className="fh-connect-form">
        <Button type="submit" variant="primary" block name="intent" value="link">
          Link and return to Stripe
        </Button>
        <Button type="submit" variant="secondary" block name="intent" value="cancel">
          Cancel
        </Button>
      </form>
    </ConnectFrame>
  );
}
