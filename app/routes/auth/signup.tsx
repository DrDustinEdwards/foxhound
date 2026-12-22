import { signInMethods } from "@dustinedwards/site-runtime/sign-in";
import { redirect, useNavigation } from "react-router";

import {
  AuthCard,
  AuthFootnote,
  AuthHeading,
  SIGN_IN_CODE_QUERY,
  SignInLinkForm,
  SignInLinkSent,
  SocialContinue,
} from "~/components/auth-card";
import { AuthLink } from "~/components/auth-link";
import {
  checkAuthLimit,
  limitedData,
  SIGN_IN_LIMITED,
  SIGN_UP_LIMITED,
} from "~/lib/auth/rate-limit.server";
import { safeNextPath } from "@dustinedwards/site-runtime/sign-in-form";
import { DEFAULT_NEXT_PATH, HELD_INSTALL_NOTE, HELD_INSTALL_PATH } from "~/lib/auth/next-path";
import { signedInLanding } from "~/lib/auth/landing.server";
import { getSession } from "~/lib/auth/session";
import { answerSignInForm } from "~/lib/auth/sign-in-link.server";
import { RECOVERY_FEE_PERCENT } from "~/lib/billing/page";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import type { Route } from "./+types/signup";
import { noindexMeta } from "~/lib/seo/noindex";
import { readForm } from "@dustinedwards/site-runtime/body";
import { BODY_MAX_BYTES } from "~/lib/http/body";

// /signup: the family's one sign-in (site-runtime ./sign-in): Google, Apple, or an emailed link, which signs in an existing merchant too. No passkey button: a new merchant has none yet, and the link offers one. The agree-to-Terms line is the assent the Terms' arbitration and fee clauses rest on. No "We start recovering immediately" clause: a soft failure waits for Stripe's own retries, so no single timing clause is true.

export const meta = noindexMeta("Sign up - Foxhound");

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  // next= is where to land once signed up: the invite page sends a signed-out "Accept invite" here with next=/invite/:token, so the invite is accepted on the way back.
  const next = safeNextPath(new URL(request.url).searchParams.get("next"), {
    fallback: DEFAULT_NEXT_PATH,
  });
  const session = await getSession(env, request);
  if (session) throw redirect(await signedInLanding(env, session, next));
  return { next, methods: signInMethods(env, { social: true }) };
}

export async function action({ request, context }: Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  // First, before the form is read: the shared auth bucket, then five signups an hour. A typed code (the query says so) sends no mail and spends only the shared bucket, as a sign-in does.
  const isCode = new URL(request.url).searchParams.has(SIGN_IN_CODE_QUERY);
  const refusal = await checkAuthLimit(env, request, isCode ? "credential" : "signup");
  if (refusal) {
    return limitedData(
      { sent: null, error: isCode ? SIGN_IN_LIMITED : SIGN_UP_LIMITED, codeError: null },
      refusal,
    );
  }

  return answerSignInForm(env, request, await readForm(request, BODY_MAX_BYTES));
}

export default function Signup({ loaderData, actionData }: Route.ComponentProps) {
  const busy = useNavigation().state !== "idle";
  // Carried only when it says somewhere other than the default, so the plain
  // page is unchanged.
  const carriedNext = loaderData.next !== DEFAULT_NEXT_PATH ? loaderData.next : undefined;

  return (
    <AuthCard>
      <AuthHeading
        title="Create your account"
        subtitle={
          loaderData.next === HELD_INSTALL_PATH
            ? HELD_INSTALL_NOTE
            : `Next you connect Stripe. You pay ${RECOVERY_FEE_PERCENT}% of what we recover, nothing until then.`
        }
      />

      {actionData?.sent ? (
        <SignInLinkSent
          idPrefix="signup"
          email={actionData.sent}
          next={carriedNext}
          error={actionData.codeError}
          busy={busy}
        />
      ) : (
        <>
          <SocialContinue methods={loaderData.methods} next={carriedNext} />
          <SignInLinkForm
            primary
            idPrefix="signup"
            next={carriedNext}
            turnstileSiteKey={loaderData.methods.turnstileSiteKey}
            error={actionData?.error ?? null}
            busy={busy}
            attempt={actionData}
          />
          <AuthFootnote>
            By continuing, you agree to the <AuthLink to="/terms">Terms of Service</AuthLink> and
            the <AuthLink to="/privacy">Privacy Policy</AuthLink>.
          </AuthFootnote>
        </>
      )}

      <AuthFootnote>
        Already have an account?{" "}
        <AuthLink to={carriedNext ? `/login?next=${encodeURIComponent(carriedNext)}` : "/login"}>
          Sign in
        </AuthLink>
      </AuthFootnote>
    </AuthCard>
  );
}
