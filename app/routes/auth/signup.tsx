import { signInMethods } from "@dustinedwards/site-runtime/sign-in";
import { redirect, useNavigation } from "react-router";

import {
  AuthFootnote,
  TermsFootnote,
  SIGN_IN_CODE_QUERY,
  SignInLinkForm,
  SignInLinkSent,
  SocialContinue,
} from "~/components/auth-card";
import { AuthCard, AuthHeading, AuthLink } from "~/components/auth-link";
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

// /signup. No passkey button: a new merchant has none yet. The agree-to-Terms line is the assent the Terms' arbitration and fee clauses rest on. No "We start recovering immediately" clause: a soft failure waits for Stripe's own retries.

export const meta = noindexMeta("Sign up - Foxhound");

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  // The invite page sends next=/invite/:token here.
  const next = safeNextPath(new URL(request.url).searchParams.get("next"), {
    fallback: DEFAULT_NEXT_PATH,
  });
  const session = await getSession(env, request);
  if (session) throw redirect(await signedInLanding(env, session, next));
  return { next, methods: signInMethods(env, { social: true }) };
}

export async function action({ request, context }: Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  // First, before the form is read. A typed code sends no mail and spends only the shared bucket, not the signup one.
  const isCode = new URL(request.url).searchParams.has(SIGN_IN_CODE_QUERY);
  const refusal = await checkAuthLimit(env, request, isCode ? "credential" : "signup");
  if (refusal) {
    return limitedData(
      { sent: null, error: isCode ? SIGN_IN_LIMITED : SIGN_UP_LIMITED, codeError: null },
      refusal,
    );
  }

  const form = await readForm(request, BODY_MAX_BYTES);
  // The query only said a code was coming: a form that asks for mail instead spends the signup budget after all.
  if (isCode && form.get("intent") !== "code") {
    const late = await checkAuthLimit(env, request, "signup");
    if (late) return limitedData({ sent: null, error: SIGN_UP_LIMITED, codeError: null }, late);
  }
  return answerSignInForm(env, request, form);
}

export default function Signup({ loaderData, actionData }: Route.ComponentProps) {
  const busy = useNavigation().state !== "idle";
  const carriedNext = loaderData.next !== DEFAULT_NEXT_PATH ? loaderData.next : undefined;

  return (
    <AuthCard>
      <AuthHeading
        title="Create Your Account"
        subtitle={
          loaderData.next === HELD_INSTALL_PATH
            ? HELD_INSTALL_NOTE
            : `You connect Stripe next. You pay ${RECOVERY_FEE_PERCENT}% of what Foxhound recovers.`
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
          <TermsFootnote />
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
