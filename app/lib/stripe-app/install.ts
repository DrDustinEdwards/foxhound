// THE STRIPE APP'S INSTALL LINK, where the Connect Stripe button sends a person. It is the app's live-mode public
// install link from the app's Settings tab in the Stripe Apps dashboard (docs.stripe.com/stripe-apps/api-authentication/oauth),
// already carrying client_id and redirect_uri; only the CSRF state is added here. The redirect is
// /stripe-app/installed, which stripe-app/stripe-app.json lists in allowed_redirect_uris.

/** The link with this flow's state, or null when no install link is configured. */
export function buildAppInstallUrl(env: Env, state: string): string | null {
  if (!env.STRIPE_APP_INSTALL_URL) return null;
  const url = new URL(env.STRIPE_APP_INSTALL_URL);
  url.searchParams.set("state", state);
  return url.toString();
}
