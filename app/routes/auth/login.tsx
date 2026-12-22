import { signInMethods } from "@dustinedwards/site-runtime/sign-in";
import { redirect, useNavigation } from "react-router";

import {
  AuthCard,
  AuthFootnote,
  AuthHeading,
  PasskeyContinue,
  SignInLinkForm,
  SignInLinkSent,
  SocialContinue,
} from "~/components/auth-card";
import { AuthLink } from "~/components/auth-link";
import { checkAuthLimit, limitedData, SIGN_IN_LIMITED } from "~/lib/auth/rate-limit.server";
import { safeNextPath } from "@dustinedwards/site-runtime/sign-in-form";
import {
  DEFAULT_NEXT_PATH,
  HELD_INSTALL_NOTE,
  HELD_INSTALL_PATH,
  REAUTH_PARAM,
} from "~/lib/auth/next-path";
import { signedInLanding } from "~/lib/auth/landing.server";
import { getSession } from "~/lib/auth/session";
import { answerSignInForm, loginErrorMessage } from "~/lib/auth/sign-in-link.server";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import type { Route } from "./+types/login";
import { noindexMeta } from "~/lib/seo/noindex";
import { readForm } from "@dustinedwards/site-runtime/body";
import { BODY_MAX_BYTES } from "~/lib/http/body";

// /login: the family's one sign-in (site-runtime ./sign-in): a passkey first, Google and Apple, and an emailed link.

export const meta = noindexMeta("Sign in - Foxhound");

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const params = new URL(request.url).searchParams;
  // Where to land after signing in: /oauth/authorize relies on next= to bring a signed-out merchant back to the consent page with every parameter. Anything that is not a path on this site lands on /console.
  const next = safeNextPath(params.get("next"), { fallback: DEFAULT_NEXT_PATH });
  // A signed-in visitor goes on, unless ?reauth (signInAgainIfStale) asks for a fresh sign-in: adding a passkey or unlinking needs one from the last 10 minutes.
  const reauth = params.has(REAUTH_PARAM);
  const session = await getSession(env, request);
  if (session && !reauth) throw redirect(await signedInLanding(env, session, next));
  const code = params.get("error");
  return {
    next,
    reauth,
    methods: signInMethods(env, { social: true }),
    error: loginErrorMessage(code),
  };
}

export async function action({ request, context }: Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  // First, before the form is read or mail is sent.
  const refusal = await checkAuthLimit(env, request, "credential");
  if (refusal) return limitedData({ sent: null, error: SIGN_IN_LIMITED, codeError: null }, refusal);

  return answerSignInForm(env, request, await readForm(request, BODY_MAX_BYTES));
}

export default function Login({ loaderData, actionData }: Route.ComponentProps) {
  const busy = useNavigation().state !== "idle";
  const error = actionData ? actionData.error : loaderData.error;
  // Carried only when it says somewhere other than the default, so the plain
  // page is unchanged.
  const carriedNext = loaderData.next !== DEFAULT_NEXT_PATH ? loaderData.next : undefined;

  return (
    <AuthCard>
      <AuthHeading
        title={loaderData.reauth ? "Sign in again" : "Welcome back"}
        subtitle={loaderData.next === HELD_INSTALL_PATH ? HELD_INSTALL_NOTE : undefined}
      />

      {actionData?.sent ? (
        <SignInLinkSent
          idPrefix="login"
          email={actionData.sent}
          next={carriedNext}
          error={actionData.codeError}
          busy={busy}
        />
      ) : (
        <>
          <PasskeyContinue next={loaderData.next} />
          <SocialContinue methods={loaderData.methods} next={carriedNext} afterPasskey />
          <SignInLinkForm
            idPrefix="login"
            turnstileSiteKey={loaderData.methods.turnstileSiteKey}
            next={carriedNext}
            error={error}
            busy={busy}
            attempt={actionData}
          />
        </>
      )}

      <AuthFootnote>
        Don&apos;t have an account?{" "}
        <AuthLink to={carriedNext ? `/signup?next=${encodeURIComponent(carriedNext)}` : "/signup"}>
          Create one
        </AuthLink>
      </AuthFootnote>
    </AuthCard>
  );
}
