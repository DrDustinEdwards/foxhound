import { PRIVATE_PAGE_HEADERS } from "@dustinedwards/site-runtime/edge-cache";
import { readForm } from "@dustinedwards/site-runtime/body";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { errorMessage } from "@dustinedwards/site-runtime/log";
import { Alert } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { and, eq, isNull } from "drizzle-orm";
import { data, redirect } from "react-router";

import "capsomer/banner.css";
import "capsomer/button.css";
import "capsomer/panel.css";
// Capsomer's tokens and the amber family (capbase layer), which the panel and the button read.
import "~/site-header.css";

import { ConnectFrame, ConnectHeading } from "~/components/connect-frame";
import { getDb, stripeConnections } from "~/db";
import { getSession, listMemberships, MEMBER_ROLE, resolveActiveMembershipFrom } from "~/lib/auth";
import type { Membership } from "~/lib/auth/account";
import { HELD_INSTALL_PATH } from "~/lib/auth/next-path";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import { isSameOriginPost } from "~/lib/oauth/redirects";
import { noindexHeader, noindexMeta } from "~/lib/seo/meta";
import {
  clearHeldInstallCookie,
  hasHeldInstall,
  holdInstall,
  peekHeldInstall,
  takeHeldInstall,
} from "~/lib/stripe-app/held-install.server";
import { appOnboardingUrl } from "~/lib/stripe-app/install";
import { planLink, requestLink, type AppInstall } from "~/lib/stripe-app/link.server";
import { exchangeAppCode, openTokens, sealTokens } from "~/lib/stripe-app/tokens.server";
import { CONNECT_ACTION, verifyConnectState } from "~/lib/stripe/connect-state";
import { clearOAuthStateCookie, readOAuthStateCookie } from "~/lib/stripe/state-cookie";

import type { Route } from "./+types/installed";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;

// /stripe-app/installed: where Stripe sends the browser after a person approves Foxhound's Stripe App (the app's
// allowed_redirect_uris), with a one-time code. The code is exchanged for the install's tokens, which become the
// signed-in person's ask to link (requestLink); nothing is attached until the merchant confirms in the app in Stripe
// as that person (app/lib/stripe-app/link.server.ts). The ask makes the app show that person's email, so it is
// recorded only when this person plainly chose this install:
// - A state /connect minted for this sign-in in this browser (and its HttpOnly cookie): they pressed Connect here.
//   The ask is recorded and they go straight back to the app in Stripe.
// - Anything else: no state (the Marketplace's own install, or a link someone sent), a state for another sign-in or
//   browser, or nobody signed in. Anyone can plant a code in a browser with a link, so the install is only held for
//   this browser (held-install.server.ts) and this page, with no code, asks the signed-in person whether to link
//   that Stripe account (its id and mode) to that Foxhound account. Only their Link, a same-origin POST, records the
//   ask. A stale state takes this road rather than a refusal: the code is spent either way, so refusing would leave
//   the person to install again, while the page is as safe, since nothing happens until they press Link.

export const handle = { privatePage: true };

export const meta = noindexMeta("Link Stripe - Foxhound");

// Drawn for one reader: kept out of caches and Web Analytics (site-runtime PRIVATE_PAGE_HEADERS).
export const headers = () => PRIVATE_PAGE_HEADERS;

export const middleware: Route.MiddlewareFunction[] = [noindexHeader];

const SIGN_IN = `/login?next=${encodeURIComponent(HELD_INSTALL_PATH)}`;

/** What the page shows: the Stripe account and mode, who is signed in, and the Foxhound account it joins (`null` is
 *  a new test account; `renews` an account it already belongs to, whose access is renewed). */
type Confirm = {
  stripeAccountId: string;
  livemode: boolean;
  email: string;
  accountName: string | null;
  renews: boolean;
};

const EXPIRED_FORM = "This page has expired. Open it again from the link Stripe sent you to.";

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  if (url.searchParams.get("error")) return bounce("denied");
  const session = await getSession(env, request);
  if (!code) return confirmPage(env, request, session);

  // Started on /connect: the state must be the one minted for this person in this browser.
  const minted =
    session && state !== null ? verifyConnectState(state, readOAuthStateCookie(request)) : null;
  const startedHere = minted?.action === CONNECT_ACTION && minted.userId === session?.user.id;

  let grant: Awaited<ReturnType<typeof exchangeAppCode>>;
  let sealed: string;
  try {
    grant = await exchangeAppCode(env, code);
    sealed = await sealTokens(env, grant.tokens);
  } catch (err) {
    // Only the message, never the error object: it can carry request context. The message holds no code or token.
    console.error("stripe app install failed:", errorMessage(err));
    return bounce("token_exchange_failed");
  }
  const install = { stripeAccountId: grant.stripeUserId, livemode: grant.livemode };
  if (session && startedHere) {
    return forPerson(env, session, install, sealed, grant.tokens.publishableKey);
  }
  return leave(session ? HELD_INSTALL_PATH : SIGN_IN, await holdInstall(env, install, sealed));
}

/** The question for this browser's held install, or where to go instead. The held install stays until the person
 *  answers, except when it cannot be theirs, when it is thrown away with the refusal. */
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
  const refusal =
    plan.kind === "held_elsewhere"
      ? "stripe_account_already_connected"
      : plan.kind === "test_account"
        ? "test_account"
        : plan.kind === "not_owner" ||
            (plan.kind === "linked" && !ownsAccount(memberships, plan.accountId))
          ? "owner_required"
          : null;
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

const ownsAccount = (memberships: Membership[], accountId: string) =>
  memberships.find((m) => m.accountId === accountId)?.role === MEMBER_ROLE.OWNER;

/** An exchanged install the person chose, for them. A live install joins their active account, which they must own;
 *  with no account yet it is held while they name one on /connect, which sends them back here. A test install makes
 *  or rejoins a test account of their own. */
async function forPerson(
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
    if (!ownsAccount(memberships, plan.accountId)) return bounce("owner_required");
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
    // Back to the app in Stripe, as after any install (docs.stripe.com/stripe-apps/patterns/onboarding-experience).
    return renewed.length > 0
      ? leave(appOnboardingUrl(install.stripeAccountId, install.livemode))
      : bounce("already_connected");
  }
  // Foxhound's part is done: back to the app in that Stripe account and mode, where Confirm finishes the link.
  return leave(appOnboardingUrl(install.stripeAccountId, install.livemode));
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
      <ConnectHeading
        title="Link this Stripe account?"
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
