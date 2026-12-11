// THE STRIPE APP'S INSTALL LINKS, where the Connect Stripe buttons send a person. Stripe gives an OAuth app one public
// install link for each place a merchant can install it: live mode, the merchant's test mode, and a sandbox
// (docs.stripe.com/stripe-apps/handling-modes: "You're responsible for implementing install links for test mode
// sandbox and general sandbox support"). They are on the app's page in the Stripe Apps dashboard, each already
// carrying client_id and redirect_uri; only the CSRF state is added here. The redirect is /stripe-app/installed, which
// stripe-app/stripe-app.json lists in allowed_redirect_uris. Which key exchanges the code that comes back is
// app/lib/stripe-app/tokens.server.ts.

/** Where a merchant installs the app. */
const INSTALL_PLACES = ["live", "test", "sandbox"] as const;
type InstallPlace = (typeof INSTALL_PLACES)[number];

export function isInstallPlace(value: unknown): value is InstallPlace {
  return (INSTALL_PLACES as readonly unknown[]).includes(value);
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
