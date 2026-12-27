import { Alert } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { PermissionList } from "capsomer/react/consent";
import type { ReactNode } from "react";
import { Form, redirect, useFormAction, useNavigation } from "react-router";
import { AuthLink } from "~/components/auth-link";

import "capsomer/banner.css";
import "capsomer/button.css";
import "capsomer/consent.css";
import "capsomer/panel.css";
// Capsomer's tokens and the amber family, which the parts above read.
import "~/site-header.css";

import { getSession } from "~/lib/auth";
import { AUDIT_LOOKBACK_DAYS } from "~/lib/constants";
import { RATE_LIMIT_AUDIT } from "~/lib/http/rate-limit-buckets";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { isIpWithinRateLimit } from "~/lib/http/rate-limit";
import { AUDIT_ACCESS_ASK, AUDIT_GRANT_MINUTES } from "~/lib/marketing/audit-access";
import { AUDIT_ACTION, buildConnectState } from "~/lib/stripe/connect-state";
import { buildAuditAuthorizeUrl } from "~/lib/stripe/connect";
import { setAuditStateCookie } from "~/lib/stripe/state-cookie";

import { noindexMeta } from "~/lib/seo/noindex";
import type { Route } from "./+types/connect";
import "~/audit-tool.css";

// The consent page and its OAuth start. Stripe refuses read_only outside Extensions, so the request is read_write and the copy says so; "What we never do" lists what Foxhound does not do, not what it cannot.
// Errors land here, not on /audit, so the retry is one click away with the reason shown.

// Hydrates: root.tsx renders <Scripts/> only for a route that says so.
export const handle = { hydrate: true };

// The sitemap and robots.txt exclude it too.
export const meta = noindexMeta("Connect Your Stripe Account - Foxhound");

const READS = [
  "Failed invoices and failed one-time payments",
  "Disputes",
  "Subscriptions and card expiry dates",
];

const NEVER_DOES = [
  "Create charges or move money",
  "Reach your payouts or bank account",
  "Store your Stripe data permanently",
];

const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  rate_limited: "Too many audit attempts from this network. Please try again later.",
  cancelled: "Stripe connection was canceled. Nothing was read.",
  invalid_state: "That audit link expired. Please start again.",
  scope_refused:
    "Stripe did not grant the access the audit asked for, so the run was refused. Nothing was read.",
  failed: "Could not complete the Stripe connection. Please try again.",
  session_expired: "That audit session expired. Connect again to see current numbers.",
};

// A signed-in merchant runs the audit in the app, on the Stripe App connection, never through this Connect grant (Stripe's review requires the app installation: docs.stripe.com/stripe-apps/publish-app). The check is here so /audit stays cacheable.
const IN_APP_AUDIT = "/audit/dashboard";

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  if (await getSession(env, request)) throw redirect(IN_APP_AUDIT);
  return {
    lookbackDays: AUDIT_LOOKBACK_DAYS,
    stripeEnabled: Boolean(env.STRIPE_CLIENT_ID),
    error: new URL(request.url).searchParams.get("error"),
  };
}

export async function action({ request, context }: Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  if (await getSession(env, request)) return redirect(IN_APP_AUDIT);

  // Fails open.
  const allowed = await isIpWithinRateLimit(env, request, "audit-connect", RATE_LIMIT_AUDIT);
  if (!allowed) return redirect("/audit/connect?error=rate_limited");

  if (!env.STRIPE_CLIENT_ID) {
    return redirect("/audit/connect?error=failed");
  }

  // Its own state cookie, so a half-finished /connect in another tab keeps its own.
  const state = buildConnectState(AUDIT_ACTION);
  return redirect(buildAuditAuthorizeUrl(env, state), {
    headers: { "Set-Cookie": setAuditStateCookie(state) },
  });
}

/** The marketing shell is not a Capsomer family, so this names the amber family itself. */
function AuditConnectFrame({ children }: { children: ReactNode }) {
  return (
    <div
      className="fh-auditconnect-block fh-cap"
      data-cap-site="foxhound"
      data-family="amber"
      data-audit-connect=""
    >
      {children}
    </div>
  );
}

const PENDING_LABEL = "Connecting to Stripe...";

export default function AuditConnect({ loaderData }: Route.ComponentProps) {
  // Only while THIS form's POST is in flight: any navigation sets the router's state.

  const navigation = useNavigation();
  const formAction = useFormAction();
  const busy =
    navigation.state !== "idle" &&
    navigation.formMethod?.toUpperCase() === "POST" &&
    navigation.formAction === formAction;
  const message = loaderData.error
    ? (OAUTH_ERROR_MESSAGES[loaderData.error] ?? "Could not connect Stripe. Please try again.")
    : null;

  return (
    <AuditConnectFrame>
      <h1 className="fh-mb-3 fh-title fh-semibold fh-text">Connect Your Stripe Account</h1>
      <p className="fh-auditconnect-text fh-body fh-relaxed fh-soft">
        {AUDIT_ACCESS_ASK} The audit only reads. It covers the last {loaderData.lookbackDays} days.
        Access ends after {AUDIT_GRANT_MINUTES} minutes unless you connect a Foxhound account.
      </p>

      {message ? (
        <div className="fh-mb-6">
          <Alert tone="crit">{message}</Alert>
        </div>
      ) : null}

      <div className="fh-auditconnect-grid">
        <PermissionList
          id="audit-connect-can"
          heading="What the Audit Reads"
          items={READS}
          allowed
        />
        <PermissionList
          id="audit-connect-cannot"
          heading="What the Audit Never Does"
          items={NEVER_DOES}
          allowed={false}
        />
      </div>

      {loaderData.stripeEnabled ? (
        <Form method="post">
          <Button
            type="submit"
            variant="primary"
            size="lg"
            wrap
            pending={busy}
            pendingLabel={PENDING_LABEL}
          >
            Authorize on Stripe and see my numbers<span aria-hidden="true"> →</span>
          </Button>
        </Form>
      ) : (
        <p className="fh-small fh-quiet">
          Stripe Connect is not configured in this environment yet.
        </p>
      )}

      <p className="fh-mt-5 fh-small">
        <AuthLink to="/demos/recovery">See a demo first</AuthLink>
      </p>
    </AuditConnectFrame>
  );
}
