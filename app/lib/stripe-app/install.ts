// THE STRIPE APP'S INSTALL LINKS, one for each place a merchant can install an OAuth app: live mode, their test mode
// and a sandbox (docs.stripe.com/stripe-apps/handling-modes). Each link already carries client_id and redirect_uri
// (/stripe-app/installed); only the CSRF state is added here.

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

/** The Dashboard's address for this app, test mode and sandboxes under /test: the only place /stripe-app/authorize
 *  sends a code (docs.stripe.com/stripe-apps/pkce-oauth-flow). */
export function appOAuthReturn(livemode: boolean): string {
  return `https://dashboard.stripe.com/${livemode ? "" : "test/"}apps-oauth/${APP_ID}`;
}

/** The app's onboarding modal (its Confirm step) over the Dashboard of the account and mode it was installed in, by
 *  Stripe's deep link https://dashboard.stripe.com/<ACCOUNT_ID>/<MODE>/<PAGE>?apps[<APP_ID>][modal]=
 *  (docs.stripe.com/stripe-apps/deep-links). An id that is not a Stripe account id is left out, so the link can go
 *  nowhere else. */
export function appOnboardingUrl(stripeAccountId: string, livemode: boolean): string {
  const account = /^acct_[A-Za-z0-9]+$/.test(stripeAccountId) ? stripeAccountId : null;
  const path = [account, livemode ? null : "test", "dashboard"].filter(Boolean).join("/");
  return `https://dashboard.stripe.com/${path}?apps[${APP_ID}][modal]=`;
}
