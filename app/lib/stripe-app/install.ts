// THE STRIPE APP'S INSTALL LINKS, where the Connect Stripe buttons send a person. Stripe gives an OAuth app one public
// install link for each place a merchant can install it: live mode, the merchant's test mode, and a sandbox
// (docs.stripe.com/stripe-apps/handling-modes: "You're responsible for implementing install links for test mode
// sandbox and general sandbox support"). They are on the app's page in the Stripe Apps dashboard, each already
// carrying client_id and redirect_uri; only the CSRF state is added here. The redirect is /stripe-app/installed, which
// stripe-app/stripe-app.json lists in allowed_redirect_uris. Which key exchanges the code that comes back is
// app/lib/stripe-app/tokens.server.ts.

/** Where a merchant installs the app. */
export const INSTALL_PLACES = ["live", "test", "sandbox"] as const;
export type InstallPlace = (typeof INSTALL_PLACES)[number];

export function isInstallPlace(value: unknown): value is InstallPlace {
  return (INSTALL_PLACES as readonly unknown[]).includes(value);
}

/** Test mode or a sandbox: an install that gets a Foxhound test account of its own, so it needs no account first. */
export function isTestPlace(value: unknown): value is Exclude<InstallPlace, "live"> {
  return value === "test" || value === "sandbox";
}

function installLink(env: Env, place: InstallPlace): string | undefined {
  if (place === "live") return env.STRIPE_APP_INSTALL_URL;
  if (place === "test") return env.STRIPE_APP_TEST_INSTALL_URL;
  return env.STRIPE_APP_SANDBOX_INSTALL_URL;
}

/** The places this environment has an install link for, in the order the page offers them. */
export function installPlaces(env: Env): InstallPlace[] {
  return INSTALL_PLACES.filter((place) => Boolean(installLink(env, place)));
}

/** A place's link with this flow's state, or null when that link is not configured. */
export function buildAppInstallUrl(
  env: Env,
  state: string,
  place: InstallPlace = "live",
): string | null {
  const link = installLink(env, place);
  if (!link) return null;
  const url = new URL(link);
  url.searchParams.set("state", state);
  return url.toString();
}

/** The app's id in stripe-app/stripe-app.json, which names its OAuth return address in the Dashboard. */
const APP_ID = "foxhound";

/** Where Stripe's PKCE flow for apps sends a person back to the app once they approve on /stripe-app/authorize:
 *  the Dashboard's own address for this app, test mode and sandboxes under /test
 *  (docs.stripe.com/stripe-apps/pkce-oauth-flow). The only address that page sends a code to. */
export function appOAuthReturn(livemode: boolean): string {
  return `https://dashboard.stripe.com/${livemode ? "" : "test/"}apps-oauth/${APP_ID}`;
}

/** Where a person goes back to Stripe once foxhoundapp.com has recorded their ask: the app's onboarding modal (its
 *  Confirm step) over the Dashboard home of the Stripe account and mode it was installed in. Stripe's deep link for a
 *  drawer or modal is https://dashboard.stripe.com/<ACCOUNT_ID>/<MODE>/<PAGE>?apps[<APP_ID>][modal]=, with `test` as
 *  the mode for test mode and every sandbox and none for live (docs.stripe.com/stripe-apps/deep-links), and Stripe
 *  asks apps to send people back after signing in on their own site (docs.stripe.com/stripe-apps/patterns/redirects,
 *  docs.stripe.com/stripe-apps/patterns/onboarding-experience). An id that is not a Stripe account id is left out, so
 *  the Dashboard opens its own default account and the link can go nowhere else. */
export function appOnboardingUrl(stripeAccountId: string, livemode: boolean): string {
  const account = /^acct_[A-Za-z0-9]+$/.test(stripeAccountId) ? stripeAccountId : null;
  const path = [account, livemode ? null : "test", "dashboard"].filter(Boolean).join("/");
  return `https://dashboard.stripe.com/${path}?apps[${APP_ID}][modal]=`;
}
