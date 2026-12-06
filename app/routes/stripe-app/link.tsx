import { Alert } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { Form, redirect, useNavigation } from "react-router";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { PRIVATE_PAGE_HEADERS } from "@dustinedwards/site-runtime/edge-cache";
import { AuthCard, AuthFootnote, AuthHeading } from "~/components/auth-card";
import { getSession } from "~/lib/auth/session";
import { SUPPORT_EMAIL } from "~/lib/seo/jsonld";
import { noindexMeta } from "~/lib/seo/meta";
import { planLink, readLinkToken, requestLink, type LinkPlan } from "~/lib/stripe-app/link.server";

import type { Route } from "./+types/link";

// /stripe-app/link: where Foxhound's Stripe App sends a person to link their Stripe account. The address carries a
// signed, 30-minute token naming the install (app/lib/stripe-app/link.server.ts). Signed out, the person signs in
// first and comes back here; signed in, they see what linking will do and ask for it with one button. That only
// records the ask: the merchant confirms it in the app in Stripe, so a forwarded link cannot attach their account.

export const meta = noindexMeta("Link Stripe - Foxhound");
// Drawn for one signed-in person, and its URL holds a token: kept out of caches and Web Analytics.
export const headers = () => PRIVATE_PAGE_HEADERS;
// root.tsx reads this to leave the Web Analytics beacon and the Search for Agents lines off the page.
export const handle = { privatePage: true };

type PageState = { kind: "expired" } | { kind: "requested" } | LinkPlan;

async function signedIn(request: Request, env: Env) {
  const session = await getSession(env, request);
  if (!session) {
    const url = new URL(request.url);
    throw redirect(`/login?next=${encodeURIComponent(url.pathname + url.search)}`);
  }
  return session;
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const token = new URL(request.url).searchParams.get("t");
  const install = await readLinkToken(env, token);
  if (!install) return { state: { kind: "expired" } as PageState, token: null };
  const session = await signedIn(request, env);
  const plan = await planLink(
    env,
    session.user.id,
    session.session.activeAccountId ?? null,
    install,
  );
  return { state: plan as PageState, token };
}

export async function action({ request, context }: Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  const form = await request.formData();
  const field = form.get("t");
  const token = typeof field === "string" ? field : null;
  const install = await readLinkToken(env, token);
  if (!install) return { state: { kind: "expired" } as PageState, token: null };
  const session = await signedIn(request, env);
  const plan = await requestLink(
    env,
    session.user.id,
    session.session.activeAccountId ?? null,
    install,
  );
  const asked = plan.kind === "join" || plan.kind === "create";
  return { state: (asked ? { kind: "requested" } : plan) as PageState, token };
}

const BACK_TO_STRIPE = "Go back to the Foxhound app in Stripe to finish.";
const CONFIRM_IN_STRIPE = "Go back to the Foxhound app in Stripe and press Confirm to finish.";

function Body({ state, token }: { state: PageState; token: string | null }) {
  const navigation = useNavigation();
  const proceed = (
    <Form method="post" className="fh-auth-form">
      <input type="hidden" name="t" value={token ?? ""} />
      <Button type="submit" variant="primary" size="lg" pending={navigation.state !== "idle"}>
        Continue
      </Button>
    </Form>
  );

  switch (state.kind) {
    case "expired":
      return (
        <AuthHeading
          title="This link has expired"
          subtitle="Open Foxhound in your Stripe Dashboard again to get a new one."
        />
      );
    case "requested":
      return <AuthHeading title="Almost done" subtitle={CONFIRM_IN_STRIPE} />;
    case "linked":
      return (
        <AuthHeading
          title="Your Stripe account is linked"
          subtitle={`It was already linked. ${BACK_TO_STRIPE}`}
        />
      );
    case "held_elsewhere":
      return (
        <>
          <AuthHeading
            title="This Stripe account is linked to another Foxhound account"
            subtitle="Sign in with that account to use it here."
          />
          <AuthFootnote>
            Need help? Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
          </AuthFootnote>
        </>
      );
    case "not_owner":
      return (
        <AuthHeading
          title="Only an owner can link Stripe"
          subtitle={`Ask an owner of ${state.accountName ?? "this Foxhound account"} to link it.`}
        />
      );
    case "join":
      return (
        <>
          <AuthHeading
            title="Link this Stripe account"
            subtitle={`It will be linked to ${state.accountName ?? "your Foxhound account"} once you confirm in Stripe.`}
          />
          {proceed}
          <Alert tone="info">
            Foxhound emails your customers only after you turn emails on in Settings.
          </Alert>
        </>
      );
    case "create":
      return state.sandbox ? (
        <>
          <AuthHeading
            title="Set up a sandbox account"
            subtitle="Your sandbox gets its own Foxhound account. It sends no emails and bills nothing."
          />
          {proceed}
        </>
      ) : (
        <>
          <AuthHeading
            title="Create your Foxhound account"
            subtitle="We'll create a Foxhound account for this Stripe account and link them once you confirm in Stripe."
          />
          {proceed}
          <Alert tone="info">
            Foxhound emails your customers only after you turn emails on in Settings.
          </Alert>
        </>
      );
  }
}

export default function StripeAppLink({ loaderData, actionData }: Route.ComponentProps) {
  const { state, token } = actionData ?? loaderData;
  return (
    <AuthCard>
      <Body state={state} token={token} />
    </AuthCard>
  );
}
