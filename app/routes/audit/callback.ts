import { redirect } from "react-router";

import { revokeAuditGrant, scheduleAuditGrantRevoke } from "~/lib/audit/grant-revoke.server";
import { RATE_LIMIT_AUDIT } from "~/lib/http/rate-limit-buckets";
import { STRIPE_AUDIT_SCOPE } from "~/lib/stripe/constants";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { isIpWithinRateLimit } from "~/lib/http/rate-limit";
import { exchangeConnectCode } from "~/lib/stripe/connect";
import { AUDIT_ACTION, verifyConnectState } from "~/lib/stripe/connect-state";
import {
  clearAuditStateCookie,
  readAuditStateCookie,
  setAuditGrantCookie,
} from "~/lib/stripe/state-cookie";

import type { Route } from "./+types/callback";

// Writes one cookie and one delayed queue message, nothing in D1, so auditing a Stripe account already connected to a Foxhound account raises no conflict.
// The state must say AUDIT_ACTION, so an audit grant and an install can never be spent on each other's branch. The granted scope is checked, not assumed.
// FOXHOUND REVOKES THE GRANT ITSELF: queued right after the exchange, before any check that could bounce; skipped at delivery if a Foxhound account holds that Stripe account live. If the queue send fails it is revoked now and the run refused: a grant nobody will revoke must not happen.

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const url = new URL(request.url);

  // Every exit clears the state cookie, so a refused flow leaves no live nonce.
  const bounce = (reason: string) =>
    redirect(`/audit/connect?error=${reason}`, {
      headers: { "Set-Cookie": clearAuditStateCookie() },
    });

  const allowed = await isIpWithinRateLimit(env, request, "audit-callback", RATE_LIMIT_AUDIT);
  if (!allowed) return bounce("rate_limited");

  const code = url.searchParams.get("code");
  if (url.searchParams.get("error") || !code) return bounce("cancelled");

  // Byte-identical to the HttpOnly cookie, and the action must be this flow's.
  const action = verifyConnectState(
    url.searchParams.get("state"),
    readAuditStateCookie(request),
  )?.action;
  if (action !== AUDIT_ACTION) return bounce("invalid_state");

  try {
    const oauth = await exchangeConnectCode(env, code);

    try {
      await scheduleAuditGrantRevoke(env, oauth.stripeUserId);
    } catch {
      console.error("audit grant revoke could not be queued; revoking now and refusing the run");
      const outcome = await revokeAuditGrant(env, oauth.stripeUserId).catch(() => "failed");
      console.error(`audit grant revoke: ${outcome}`);
      return bounce("failed");
    }

    if (oauth.scope !== STRIPE_AUDIT_SCOPE) {
      // Do not log the scope value with the account id.
      console.error("audit OAuth returned a scope other than STRIPE_AUDIT_SCOPE; refusing the run");
      return bounce("scope_refused");
    }

    // The token must not travel in the URL. The account id stays in the query but the results page refuses one that disagrees with the id sealed in the cookie.
    const target = new URL("/audit/results", url.origin);
    target.searchParams.set("account", oauth.stripeUserId);

    let grantCookie: string;
    try {
      grantCookie = await setAuditGrantCookie(env, {
        accessToken: oauth.accessToken,
        stripeAccountId: oauth.stripeUserId,
      });
    } catch {
      // Sealing only fails on a bad ENCRYPTION_KEY. The error object is never logged: the plaintext was a live token.
      console.error("audit grant seal failed: check ENCRYPTION_KEY");
      return bounce("failed");
    }

    return redirect(target.pathname + target.search, {
      headers: [
        ["Set-Cookie", clearAuditStateCookie()],
        ["Set-Cookie", grantCookie],
      ],
    });
  } catch {
    // Never log the error object: a Stripe request error can carry the exchanged token.
    return bounce("failed");
  }
}
