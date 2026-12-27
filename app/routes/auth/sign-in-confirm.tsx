import {
  confirmSignInLink,
  SIGN_IN_LINK_WORDS,
  signInLinkProblem,
} from "@dustinedwards/site-runtime/sign-in";
import { Alert } from "capsomer/react/banner";
import { data } from "react-router";

import { AuthFootnote, ConfirmForm } from "~/components/auth-card";
import { AuthCard, AuthHeading, AuthLink } from "~/components/auth-link";
import { getBetterAuth } from "~/lib/auth";
import { getSession } from "~/lib/auth/session";
import { DEFAULT_NEXT_PATH } from "~/lib/auth/next-path";
import { knownSignInError } from "~/lib/auth/sign-in-link.server";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { noindexMeta } from "~/lib/seo/noindex";

import type { Route } from "./+types/sign-in-confirm";

// /sign-in/confirm, where the emailed sign-in link opens. The GET only shows this card, so a mail scanner spends nothing; the POST signs in. A spent or expired link comes back with ?error=.

export const meta = noindexMeta("Sign in - Foxhound");

/** site-runtime's link problems, in Title Case. */
const PROBLEM_TITLES: Record<keyof typeof SIGN_IN_LINK_WORDS, string> = {
  "signed-in": "You Are Already Signed In",
  used: "This Link Was Already Used",
  expired: "This Link Has Expired",
  invalid: "This Link No Longer Works",
  missing: "This Link Is Not Complete",
  disposable: "Use a Real Email Address",
  failed: "That Sign-In Did Not Finish",
};

export async function loader({ request, context }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const error = url.searchParams.get("error");
  // Only a failed link asks who is signed in.
  const signedIn = error
    ? Boolean(await getSession(context.get(cloudflareContext).env, request))
    : false;
  const problem = signInLinkProblem(url, { signedIn });
  if (!problem) return { problem: null };
  // A refusal that is not the link's own (a disposable address) keeps Foxhound's words.
  const own = problem === "failed" ? knownSignInError(error) : null;
  return {
    problem,
    title: PROBLEM_TITLES[problem],
    text: own ?? SIGN_IN_LINK_WORDS[problem].text,
  };
}

export async function action({ request, context }: Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  const res = await confirmSignInLink(await getBetterAuth(env), request);
  // Pass Better Auth's redirect through; only its per-IP limit is handled here.
  if (res.status !== 429) return res;
  return data({ limited: true }, { status: 429 });
}

export default function SignInConfirm({ loaderData, actionData }: Route.ComponentProps) {
  if (loaderData.problem) {
    const signedIn = loaderData.problem === "signed-in";
    return (
      <AuthCard>
        <AuthHeading title={loaderData.title} />
        {loaderData.text ? <Alert tone={signedIn ? "ok" : "crit"}>{loaderData.text}</Alert> : null}
        <AuthFootnote>
          {signedIn ? (
            <AuthLink to={DEFAULT_NEXT_PATH}>Go to Foxhound</AuthLink>
          ) : (
            <AuthLink to="/login">Get a new link</AuthLink>
          )}
        </AuthFootnote>
      </AuthCard>
    );
  }

  return (
    <AuthCard>
      <AuthHeading title="Sign In to Foxhound" />
      <ConfirmForm limited={Boolean(actionData?.limited)} label="Sign in" />
    </AuthCard>
  );
}
