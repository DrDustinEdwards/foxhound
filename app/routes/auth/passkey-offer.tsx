import {
  dismissPasskeyOffer,
  sessionLookup,
  shouldOfferPasskey,
} from "@dustinedwards/site-runtime/sign-in";
import { canOfferPasskey, signInAgainIfStale } from "@dustinedwards/site-runtime/sign-in-client";
import { Alert } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { useEffect, useState } from "react";
import { Form, redirect, useNavigation } from "react-router";

import { AuthFootnote } from "~/components/auth-card";
import { AuthCard, AuthHeading } from "~/components/auth-link";
import { getBetterAuth } from "~/lib/auth";
import { betterAuthClient, reauthHref } from "~/lib/auth/client.client";
import { SETUP_PATH } from "~/lib/nav/paths";
import { recoveryState, signedInLanding } from "~/lib/auth/landing.server";
import { safeNextPath } from "@dustinedwards/site-runtime/sign-in-form";
import { DEFAULT_NEXT_PATH } from "~/lib/auth/next-path";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import type { Route } from "./+types/passkey-offer";
import { noindexMeta } from "~/lib/seo/noindex";

// /passkey, where a sign-in by emailed link, typed code, Google or Apple lands (passkeyOfferURL, app/lib/auth/sign-in-link.server.ts): it offers a passkey, so the next sign-in has no email to wait for, and goes on to `next`. A new account is not asked until its recovery has been turned on, which lands here too (routes/app/setup.tsx). Then site-runtime's shouldOfferPasskey decides: someone with a passkey, or who said "Not now" in the last 30 days, goes straight on, and so does a browser with no platform authenticator (canOfferPasskey). "Not now" posts here and is kept for the person, not the browser (dismissPasskeyOffer).

export const meta = noindexMeta("Create a passkey - Foxhound");

/** The signed-in person and where they go on to; to /login when nobody is.
 *  `next` is settled here: an account not yet on Stripe goes on to /connect
 *  rather than an empty console, and one with recovery never on to /setup. */
async function signedIn(request: Request, env: Env) {
  const auth = await getBetterAuth(env);
  const session = await auth.api.getSession(sessionLookup(request));
  if (!session) throw redirect("/login");
  const next = await signedInLanding(
    env,
    session,
    safeNextPath(new URL(request.url).searchParams.get("next"), { fallback: DEFAULT_NEXT_PATH }),
  );
  return { auth, session, next };
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const { auth, session, next } = await signedIn(request, env);
  const recovery = await recoveryState(env, session);
  if (recovery === "never") throw redirect(next);
  const passkeys = await auth.api.listPasskeys({ headers: request.headers });
  if (!(await shouldOfferPasskey(env.DB, session.user.id, passkeys))) throw redirect(next);
  // Straight from the button that turned it on, this page is the first to say so.
  return { next, recoveryOn: recovery === "on" && next === SETUP_PATH };
}

export async function action({ request, context }: Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  const { session, next } = await signedIn(request, env);
  await dismissPasskeyOffer(env.DB, session.user.id, { request });
  throw redirect(next);
}

export default function PasskeyOffer({ loaderData }: Route.ComponentProps) {
  const { next, recoveryOn } = loaderData;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigation = useNavigation();

  // A device that cannot make a passkey here is not asked.
  useEffect(() => {
    void canOfferPasskey().then((can) => {
      if (!can) window.location.replace(next);
    });
  }, [next]);

  return (
    <AuthCard>
      <AuthHeading
        title={recoveryOn ? "Recovery Is On" : "You Are Signed In"}
        subtitle="Add a passkey to skip the sign-in email next time."
      />
      <div className="fh-auth-form">
        <Button
          type="button"
          variant="primary"
          size="lg"
          pending={busy}
          onClick={() =>
            void (async () => {
              setBusy(true);
              setError(null);
              const res = await betterAuthClient.passkey.addPasskey();
              if (signInAgainIfStale(res?.error, reauthHref)) return;
              setBusy(false);
              if (res?.error) {
                setError("The passkey was not saved. Try again, or skip it for now.");
                return;
              }
              window.location.assign(next);
            })()
          }
        >
          {busy ? "Waiting for your device..." : "Create a passkey"}
        </Button>
        {error ? <Alert tone="crit">{error}</Alert> : null}
      </div>
      <AuthFootnote>
        {/* Kept for 30 days for this person, on every device. */}
        <Form method="post">
          <Button type="submit" variant="link" pending={navigation.state !== "idle"}>
            Not now
          </Button>
        </Form>
      </AuthFootnote>
    </AuthCard>
  );
}
