/**
 * Pinned Stripe API version (the installed `stripe` package's default), so
 * behavior does not depend on the account's dashboard default.
 */
export const STRIPE_API_VERSION = "2026-12-16.endive";
/**
 * The public-preview channel of the same release, for preview-only endpoints
 * such as FX Quotes, which Stripe serves only on a `.preview` version.
 */
export const STRIPE_PREVIEW_API_VERSION = STRIPE_API_VERSION.replace(/\.[a-z]+$/, ".preview");
export const STRIPE_CONNECT_AUTHORIZE_URL = "https://connect.stripe.com/oauth/authorize";
export const STRIPE_AUDIT_SCOPE = "read_write";
export const STRIPE_OAUTH_STATE_COOKIE = "__Host-stripe_oauth_state";
/** Separate from Connect's: both flows can be in flight in one browser, and a shared name would overwrite the other's
 *  state (`invalid_state`). */
export const AUDIT_OAUTH_STATE_COOKIE = "__Host-audit_oauth_state";
export const STRIPE_OAUTH_STATE_TTL_SECONDS = 600;
/** The anonymous audit's access-token cookie, scoped to /audit. It carries the whole token (stored in no table). */
// __Secure-, not __Host-: __Host- requires Path=/, and Path=/audit keeps the token off every other request.
export const AUDIT_TOKEN_COOKIE = "__Secure-audit_access_token";
/** Also the delay before Foxhound revokes the audit's Stripe grant, unless an account holds it live. */

export const AUDIT_TOKEN_TTL_SECONDS = 300;
