import { PRIVATE_PAGE_HEADERS } from "@dustinedwards/site-runtime/edge-cache";
import { readForm } from "@dustinedwards/site-runtime/body";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { Button } from "capsomer/react/button";
import { ButtonLink } from "capsomer/react/link";
import { data, redirect } from "react-router";

import "capsomer/button.css";
import "capsomer/panel.css";
// Capsomer's tokens and the amber family (capbase layer), which the panel and the button read.
import "~/site-header.css";

import { AuthHeading } from "~/components/auth-link";
import { ConnectFrame } from "~/components/connect-frame";
import { loginRedirectPath } from "~/lib/auth/next-path";
import { getSession } from "~/lib/auth/session";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import { isWithinRateLimit } from "~/lib/http/rate-limit";
import { RATE_LIMIT_OAUTH_APPROVE } from "~/lib/http/rate-limit-buckets";
import { CHALLENGE_SHAPE, MAX_FIELD } from "~/lib/oauth/provider.server";
import { isSameOriginPost } from "~/lib/oauth/redirects";
import { appOAuthReturn } from "~/lib/stripe-app/install";
import { issueClaimCode, pendingClaim, type AppInstall } from "~/lib/stripe-app/claims.server";
import { ownedLink, requestOwnerClaim } from "~/lib/stripe-app/link.server";
import { noindexHeader, noindexMeta } from "~/lib/seo/noindex";

import type { Route } from "./+types/authorize";

// /stripe-app/authorize: the provider side of Stripe's PKCE flow for apps (docs.stripe.com/stripe-apps/pkce-oauth-flow).
// The person approves only their own waiting request to link the Stripe account the app names or, once it is linked to
// an account they own, that they are the Stripe user approving its disputes; the code goes back to the Dashboard, and
// the app confirms with it and its verifier (link.server.ts confirmLink).
// - The return address is built from the mode, never taken from the URL, so a code goes to the Dashboard only.
// - The Stripe account in the URL is unsigned: it only picks the request, and the app's confirm is signed for it.

export const handle = { privatePage: true };

export const meta = noindexMeta("Confirm the link - Foxhound");

// Drawn for one reader: kept out of caches and Web Analytics (site-runtime PRIVATE_PAGE_HEADERS).
export const headers = () => PRIVATE_PAGE_HEADERS;

export const middleware: Route.MiddlewareFunction[] = [noindexHeader];

const STRIPE_ACCOUNT = /^acct_[A-Za-z0-9]{1,64}$/;

/** A request the app made, or null when any field is missing or malformed. */
function readRequest(params: URLSearchParams) {
  const stripeAccountId = params.get("stripe_account") ?? "";
  const mode = params.get("mode");
  const state = params.get("state") ?? "";
  const challenge = params.get("code_challenge") ?? "";
  if (!STRIPE_ACCOUNT.test(stripeAccountId) || (mode !== "live" && mode !== "test")) return null;
  if (state === "" || state.length > MAX_FIELD) return null;
  if (params.get("code_challenge_method") !== "S256" || !CHALLENGE_SHAPE.test(challenge))
    return null;
  const install: AppInstall = { stripeAccountId, livemode: mode === "live" };
  const returnTo = appOAuthReturn(install.livemode);
  if (params.get("redirect_uri") !== returnTo) return null;
  return { install, state, challenge, returnTo };
}

/** The Dashboard address with the answer for the app: a code, or the refusal. */
function backToApp(returnTo: string, state: string, answer: Record<string, string>): string {
  const target = new URL(returnTo);
  for (const [k, v] of Object.entries(answer)) target.searchParams.set(k, v);
  target.searchParams.set("state", state);
  return target.toString();
}

const NOT_VALID =
  "This request is no longer valid. Press Confirm in the Foxhound app in Stripe again.";
const NOT_YOURS =
  "It may have expired, or you may be signed in to a different Foxhound account. If this Stripe account is already linked, sign in as an owner of that Foxhound account. If you are linking it now, connect again.";
const TOO_MANY = "Too many attempts. Wait a minute and try again.";

type View =
  | { ok: false; message: string }
  | {
      ok: true;
      linked: { name: string | null } | null;
      email: string;
      stripeAccountId: string;
      livemode: boolean;
    };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const url = new URL(request.url);
  const asked = readRequest(url.searchParams);
  if (!asked) return data<View>({ ok: false, message: NOT_VALID }, { status: 400 });
  const session = await getSession(env, request);
  if (!session) throw redirect(loginRedirectPath(url));
  const linked = await ownedLink(env, asked.install, session.user.id);
  if (!linked && (await pendingClaim(env, asked.install))?.userId !== session.user.id) {
    return data<View>({ ok: false, message: NOT_YOURS }, { status: 404 });
  }
  return data<View>({
    ok: true,
    linked: linked && { name: linked.accountName },
    email: session.user.email,
    stripeAccountId: asked.install.stripeAccountId,
    livemode: asked.install.livemode,
  });
}

export async function action({ request, context }: Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  if (!isSameOriginPost(request))
    return data<View>({ ok: false, message: NOT_VALID }, { status: 403 });
  // The request rides in the page's own query string; the form adds only the person's answer.
  const asked = readRequest(new URL(request.url).searchParams);
  if (!asked) return data<View>({ ok: false, message: NOT_VALID }, { status: 400 });
  const session = await getSession(env, request);
  if (!session) return data<View>({ ok: false, message: NOT_VALID }, { status: 401 });
  const form = await readForm(request, BODY_MAX_BYTES);
  if (form.get("intent") === "deny") {
    return redirect(backToApp(asked.returnTo, asked.state, { error: "access_denied" }));
  }
  if (form.get("intent") !== "allow")
    return data<View>({ ok: false, message: NOT_VALID }, { status: 400 });
  const within = await isWithinRateLimit(
    env,
    "stripe-app-authorize",
    session.user.id,
    RATE_LIMIT_OAUTH_APPROVE.max,
    RATE_LIMIT_OAUTH_APPROVE.windowMs,
  );
  if (!within) return data<View>({ ok: false, message: TOO_MANY }, { status: 429 });
  await requestOwnerClaim(env, asked.install, {
    userId: session.user.id,
    sessionId: session.session.id,
  });
  const code = await issueClaimCode(env, asked.install, session.user.id, asked.challenge);
  if (!code) return data<View>({ ok: false, message: NOT_YOURS }, { status: 404 });
  return redirect(backToApp(asked.returnTo, asked.state, { code }));
}

export default function StripeAppAuthorize({ loaderData, actionData }: Route.ComponentProps) {
  const view = actionData ?? loaderData;
  if (!view.ok) {
    return (
      <ConnectFrame>
        <AuthHeading title="This Link Did Not Work" subtitle={view.message} />
        {view.message === NOT_YOURS ? (
          <ButtonLink to="/connect" variant="primary" block>
            Connect again
          </ButtonLink>
        ) : null}
      </ConnectFrame>
    );
  }
  const account = `Stripe account ID ${view.stripeAccountId}${view.livemode ? "" : ", test data"}`;
  return (
    <ConnectFrame>
      <AuthHeading
        title={view.linked ? "Confirm You Are an Owner" : "Link Foxhound to Stripe"}
        subtitle={
          view.linked
            ? `You are signed in as ${view.email}. Confirm only if you just pressed Confirm in Stripe for ${view.linked.name ?? "this account"} (${account}). You can then approve its dispute responses in Stripe.`
            : `You are signed in as ${view.email}. Confirm only if you started linking ${account} to Foxhound.`
        }
      />
      {/* A plain post to this same address, query string and all: the page needs no script. */}
      <form method="post" className="fh-connect-form">
        <Button type="submit" variant="primary" block name="intent" value="allow">
          Confirm and return to Stripe
        </Button>
        <Button type="submit" variant="quiet" block name="intent" value="deny">
          Cancel
        </Button>
      </form>
      {/* Stripe's return address for an app's OAuth names no account (docs.stripe.com/stripe-apps/pkce-oauth-flow:
          dashboard.stripe.com/[test/]apps-oauth/<app id>), so the Dashboard opens on the account it last showed. */}
      <p className="fh-auth-after fh-tiny fh-quiet">
        Stripe returns you to the account you last used in the Dashboard. If that is not account ID{" "}
        {view.stripeAccountId}, switch to it in Stripe and press Confirm again.
      </p>
    </ConnectFrame>
  );
}
