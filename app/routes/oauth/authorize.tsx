import { PRIVATE_PAGE_HEADERS } from "@dustinedwards/site-runtime/edge-cache";
import { ConsentRefusal, ConsentScreen } from "capsomer/react/consent";
import type { FormHTMLAttributes, ReactNode } from "react";
import { data, Form, redirect, useNavigation } from "react-router";
import { describeRedirect } from "@dustinedwards/site-runtime/mcp-login";

import "capsomer/banner.css";
import "capsomer/button.css";
import "capsomer/field.css";
import "capsomer/panel.css";
import "capsomer/consent.css";
// Capsomer's tokens and the amber family: this page has no site header to load them.
import "~/site-header.css";

import { Wordmark } from "~/components/wordmark";
import { getDb } from "~/db";
import { isOwner } from "~/lib/auth";
import { resolveActiveMembership } from "~/lib/auth/account";
import { getSession } from "~/lib/auth/session";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { RATE_LIMIT_OAUTH_APPROVE, RATE_LIMIT_OAUTH_DOCUMENT } from "~/lib/http/rate-limit-buckets";
import { isIpWithinRateLimit, isWithinRateLimit } from "~/lib/http/rate-limit";
import { isMetadataDocumentClientId } from "~/lib/oauth/client-metadata.server";
import { CONSENT_CAPABILITIES } from "~/lib/oauth/consent-copy";
import { grantedScopes, MERCHANT_SCOPES } from "~/lib/oauth/metadata";
import {
  checkAuthorizeRequest,
  denyRedirect,
  issueAuthorizationCode,
} from "~/lib/oauth/provider.server";
import { isSameOriginPost } from "~/lib/oauth/redirects";

import type { Route } from "./+types/authorize";
import { noindexMeta, noindexHeader } from "~/lib/seo/noindex";
import { sourceOfMcpClient, VIA_PARAM, type SignupSource } from "~/lib/signup-source";
import { readForm } from "@dustinedwards/site-runtime/body";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import "~/auth.css";

// /oauth/authorize: a signed-in merchant lets an external agent connect to one Foxhound account.
// - The signed-out round trip keeps EVERY query parameter (RFC 8707's resource included).
// - The scope a URL asks for can never raise what is granted: every grant holds merchant.read, merchant.write only when the owner ticks "Allow changes".
// - The account is the session's active one, resolved again in the action.

// Hydrates: root.tsx renders <Scripts/> only for a route that says so.
export const handle = { hydrate: true, privatePage: true };

export const meta = noindexMeta("Authorize access - Foxhound");

// Kept out of caches and Web Analytics.
export const headers = () => PRIVATE_PAGE_HEADERS;

export const middleware: Route.MiddlewareFunction[] = [noindexHeader];

type Refusal = { ok: false; title: string; message: string };
type Consent = {
  ok: true;
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  /** The publishing host of a metadata-document client; null for a registered client, whose name is its own claim. */
  publishedBy: string | null;
  redirectHost: string;
  /** Non-null when the access goes to an app on this computer. */
  redirectWarning: string | null;
  /** A consistency check only, never the authority. */
  accountId: string;
  accountName: string;
  email: string;
};

/** `via` tags a person who signs up from here with the app that sent them (signup-source.ts). */
function loginRedirect(params: URLSearchParams, via?: SignupSource): Response {
  const search = new URLSearchParams();
  for (const [k, v] of params) if (k !== "intent") search.append(k, v);
  const next = `/oauth/authorize?${search.toString()}`;
  const tag = via ? `&${VIA_PARAM}=${via}` : "";
  return redirect(`/login?next=${encodeURIComponent(next)}${tag}`);
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const params = new URL(request.url).searchParams;
  const db = getDb(env);

  if (
    isMetadataDocumentClientId(params.get("client_id") ?? "") &&
    !(await isIpWithinRateLimit(env, request, "oauth-document", RATE_LIMIT_OAUTH_DOCUMENT))
  ) {
    return data<Refusal>(
      { ok: false, title: "Too many attempts", message: TOO_MANY },
      { status: 429 },
    );
  }

  // Before the session: a bad or unknown-client request is a 400 with no sign-in detour.
  const check = await checkAuthorizeRequest(db, params, new URL(request.url).origin);
  if (!check.ok)
    return data<Refusal>(
      { ok: false, title: check.title, message: check.message },
      { status: 400 },
    );

  const session = await getSession(env, request);
  if (!session) {
    const client = check.metadataDocument ? check.clientId : check.redirectUri;
    throw loginRedirect(params, sourceOfMcpClient(client));
  }

  const membership = await resolveActiveMembership(
    db,
    session.user.id,
    session.session.activeAccountId ?? null,
  );
  if (!membership) throw redirect("/connect");
  // The grant carries write tools, so only the account owner approves one.
  if (!isOwner(membership)) {
    return data<Refusal>(
      { ok: false, title: "Owner approval needed", message: OWNER_ONLY },
      { status: 403 },
    );
  }

  const redirectTo = describeRedirect(check.redirectUri);
  const consent: Consent = {
    ok: true,
    clientId: check.clientId,
    clientName: check.clientName,
    redirectUri: check.redirectUri,
    state: check.state,
    codeChallenge: check.codeChallenge,
    publishedBy: check.metadataDocument ? new URL(check.clientId).hostname : null,
    redirectHost: redirectTo.host,
    redirectWarning: redirectTo.warning,
    accountId: membership.accountId,
    accountName: membership.accountName ?? session.user.email,
    email: session.user.email,
  };
  return consent;
}

/** Never a raw error code on the card. */
const EXPIRED_REQUEST =
  "This request is no longer valid. Start again from the app you are connecting.";
const TOO_MANY = "Too many attempts. Wait a minute and try again.";
const DEMO_REFUSED = "The demo account cannot be connected.";
const OWNER_ONLY = "Only the account owner can connect an app to this account.";
const ACCOUNT_CHANGED =
  "Your active account changed in another tab. Check the account above and approve again.";

export async function action({ request, context }: Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);

  if (!isSameOriginPost(request)) return data({ error: EXPIRED_REQUEST }, { status: 403 });
  const self = new URL(request.url).origin;

  const form = await readForm(request, BODY_MAX_BYTES);
  const params = new URLSearchParams();
  for (const [k, v] of form) if (typeof v === "string") params.append(k, v);

  const session = await getSession(env, request);
  if (!session) throw loginRedirect(params);

  const db = getDb(env);
  // The loader's budget again: checking a metadata-document client fetches its document.
  if (
    isMetadataDocumentClientId(params.get("client_id") ?? "") &&
    !(await isIpWithinRateLimit(env, request, "oauth-document", RATE_LIMIT_OAUTH_DOCUMENT))
  ) {
    return data({ error: TOO_MANY }, { status: 429 });
  }
  // Re-checked: no hidden input is trusted, so a tampered redirect URI is never followed.
  const check = await checkAuthorizeRequest(db, params, self);
  if (!check.ok) return data({ error: EXPIRED_REQUEST }, { status: 400 });

  // This origin is the issuer, sent back as iss (RFC 9207).
  if (params.get("intent") === "deny") {
    return redirect(denyRedirect(check.redirectUri, check.state, self));
  }
  // Only the Allow button approves; a post that names no answer is not one.
  if (params.get("intent") !== "allow") return data({ error: EXPIRED_REQUEST }, { status: 400 });

  const within = await isWithinRateLimit(
    env,
    "oauth-approve",
    session.user.id,
    RATE_LIMIT_OAUTH_APPROVE.max,
    RATE_LIMIT_OAUTH_APPROVE.windowMs,
  );
  if (!within) return data({ error: TOO_MANY }, { status: 429 });

  const membership = await resolveActiveMembership(
    db,
    session.user.id,
    session.session.activeAccountId ?? null,
  );
  if (!membership) throw redirect("/connect");
  if (!isOwner(membership)) return data({ error: OWNER_ONLY }, { status: 403 });

  // The account the card showed must be the one approved: the posted id can only refuse, never choose (a switch in another tab).
  if (params.get("account_id") !== membership.accountId) {
    return data({ error: ACCOUNT_CHANGED }, { status: 409 });
  }

  const target = await issueAuthorizationCode(db, {
    clientId: check.clientId,
    metadataDocument: check.metadataDocument
      ? { clientName: check.clientName, redirectUris: check.redirectUris }
      : null,
    redirectUri: check.redirectUri,
    state: check.state,
    codeChallenge: check.codeChallenge,
    accountId: membership.accountId,
    userId: session.user.id,
    // What the owner ticked, never what the client asked for.
    scopes: grantedScopes(params.get("allow_write") === "1"),
    issuer: self,
    now: new Date(),
  });
  if (!target) return data({ error: DEMO_REFUSED }, { status: 403 });
  return redirect(target);
}

// The words are site-runtime's MCP consent page's (mcp-login.mjs).
function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="fh-auth-screen-left fh-cap" data-cap-site="foxhound" data-family="amber">
      {children}
    </div>
  );
}

// React Router's Form, for its pending state; its props are narrower than the screen expects.
function PostForm({ className, children }: FormHTMLAttributes<HTMLFormElement>) {
  return (
    <Form method="post" className={className}>
      {children}
    </Form>
  );
}

export default function Authorize({ loaderData, actionData }: Route.ComponentProps) {
  const navigation = useNavigation();
  const intent = navigation.state !== "idle" ? navigation.formData?.get("intent") : null;
  const submitting = intent === "allow" || intent === "deny" ? intent : null;

  if (!loaderData.ok) {
    return (
      <Frame>
        <ConsentRefusal title={loaderData.title}>{loaderData.message}</ConsentRefusal>
      </Frame>
    );
  }

  const consent = loaderData;
  const error = actionData && "error" in actionData ? actionData.error : null;

  return (
    <Frame>
      <ConsentScreen
        client={consent.clientName}
        product="Foxhound"
        publishedBy={consent.publishedBy}
        redirectHost={consent.redirectHost}
        redirectWarning={consent.redirectWarning}
        account={{ name: consent.accountName, email: consent.email }}
        can={CONSENT_CAPABILITIES.filter((c) => !c.write).map((c) => c.text)}
        write={{
          items: CONSENT_CAPABILITIES.filter((c) => c.write).map((c) => c.text),
          scope: MERCHANT_SCOPES.write,
          // Never ticked for the owner, whatever the app asked for.
          defaultChecked: false,
        }}
        error={error}
        hidden={{
          client_id: consent.clientId,
          redirect_uri: consent.redirectUri,
          response_type: "code",
          code_challenge: consent.codeChallenge,
          code_challenge_method: "S256",
          account_id: consent.accountId,
          state: consent.state || undefined,
        }}
        submitting={submitting}
        brand={<Wordmark size="title" />}
        footnote="Foxhound never shares your Stripe access token with third-party clients."
        Form={PostForm}
      />
    </Frame>
  );
}
