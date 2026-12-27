import { PRIVATE_PAGE_HEADERS } from "@dustinedwards/site-runtime/edge-cache";
import { Button } from "capsomer/react/button";
import { ButtonLink } from "capsomer/react/link";
import { data, Form, redirect, useNavigation } from "react-router";

import { AuthCard, AuthHeading } from "~/components/auth-link";
import { getDb } from "~/db";
import { acceptInvite, getInviteByToken, getSession, setSessionActiveAccount } from "~/lib/auth";
import type { Db } from "~/db";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { readCookie } from "@dustinedwards/site-runtime/headers";
import { bare, setHostCookie } from "~/lib/http/cookies";

import type { Route } from "./+types/invite";

// /invite/:token. Signed out, the token goes into a short HttpOnly cookie through sign-up, and the loader accepts the invite on return with no second click.

// Hydrates: root.tsx renders <Scripts/> only for a route that says so.
export const handle = { hydrate: true, privatePage: true };

export function meta() {
  return [{ title: "Team Invite - Foxhound" }];
}

/** A __Host- cookie, so no sibling host can set one. */
const INVITE_COOKIE = "__Host-invite_token";
const INVITE_COOKIE_SECONDS = 3600;
const setInviteCookie = (token: string) =>
  setHostCookie(INVITE_COOKIE, token, INVITE_COOKIE_SECONDS);
const clearInviteCookie = () => setHostCookie(INVITE_COOKIE, "", 0);
const readInviteCookie = (request: Request) => readCookie(request, bare(INVITE_COOKIE));

// Also said to a caller under another address: naming the invited one would tell anyone holding the link who it was for.
const INVALID = "The link is invalid or has expired. Ask the person who invited you for a new one.";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;

async function accept(db: Db, token: string, session: Session, headers?: HeadersInit) {
  const result = await acceptInvite(db, token, session.user.id, session.user.email);
  if (result.ok) {
    // Point the session at the joined (or already held) account.
    await setSessionActiveAccount(db, session.session.id, result.accountId);
    return redirect("/console", { headers });
  }
  const status = result.reason === "email_mismatch" ? 403 : 400;
  return data({ accountName: null, error: INVALID }, { status, headers });
}

// The URL holds a token: kept out of caches and Web Analytics.
export const headers = () => PRIVATE_PAGE_HEADERS;

async function loadInvite(context: Route.LoaderArgs["context"], request: Request, token: string) {
  const { env } = context.get(cloudflareContext);
  const db = getDb(env);
  const [session, invite] = await Promise.all([
    getSession(env, request),
    getInviteByToken(db, token),
  ]);
  return { db, session, invite };
}

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const { db, session, invite } = await loadInvite(context, request, params.token);
  const carried = readInviteCookie(request) === params.token;

  if (!invite) {
    return data(
      { accountName: null, error: INVALID },
      carried ? { headers: { "Set-Cookie": clearInviteCookie() } } : undefined,
    );
  }
  // Back from sign-up after a signed-out "Accept invite".
  if (session && carried) {
    return accept(db, params.token, session, { "Set-Cookie": clearInviteCookie() });
  }
  return data({ accountName: invite.accountName, error: null as string | null });
}

export async function action({ request, params, context }: Route.ActionArgs) {
  const { db, session, invite } = await loadInvite(context, request, params.token);
  if (!invite) return data({ accountName: null, error: INVALID }, { status: 404 });

  if (!session) {
    const next = `/invite/${params.token}`;
    return redirect(`/signup?next=${encodeURIComponent(next)}`, {
      headers: { "Set-Cookie": setInviteCookie(params.token) },
    });
  }
  return accept(db, params.token, session);
}

export default function Invite({ loaderData, actionData }: Route.ComponentProps) {
  const busy = useNavigation().state !== "idle";
  const error = actionData?.error ?? loaderData.error;

  return (
    <AuthCard>
      {error ? (
        <div role="alert">
          <AuthHeading title="This Invite Does Not Work" subtitle={error} />
          <ButtonLink to="/login" variant="primary" size="lg" block>
            Sign in
          </ButtonLink>
        </div>
      ) : (
        <>
          <AuthHeading
            title={`Join ${loaderData.accountName ?? "the Team"}`}
            subtitle="You were invited to this Foxhound account."
          />
          <Form method="post" className="fh-auth-form">
            <Button type="submit" variant="primary" size="lg" pending={busy}>
              {busy ? "Accepting..." : "Accept invite"}
            </Button>
          </Form>
        </>
      )}
    </AuthCard>
  );
}
