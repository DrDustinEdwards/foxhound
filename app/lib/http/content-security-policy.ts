// Foxhound's CSP source list; header set, merge, Report-Only stage and nonce come from site-runtime.
//  - script-src needs a per-request nonce for React Router's inline module scripts. A stored edge page gets a
//    fresh one per reader (renewNonce).
//  - style="" attributes are allowed; the two inline <style> elements are trusted by hash (inline-styles.ts).
//  - form-action names the Stripe origins a native POST redirects to (Checkout, Connect, the Marketplace install
//    link, and the Dashboard from /stripe-app/authorize and /stripe-app/installed). Chromium cancels a form
//    navigation that redirects outside it. Pass the same `formTargets` to site-runtime's checkSecurityHeaders.
//  - No external origins but Cloudflare's (Turnstile and the Web Analytics beacon; fonts are self-hosted), except
//    that /p/:token alone also names Stripe.js's origins for the Payment Element (docs.stripe.com/security/guide).

import { pageSecurity } from "@dustinedwards/site-runtime/page-headers";
import { TRUSTED_TYPES_NAMES } from "@dustinedwards/site-runtime/trusted-types";
import { TURNSTILE_ORIGIN } from "@dustinedwards/site-runtime/turnstile";

import {
  STRIPE_API_ORIGIN,
  STRIPE_JS_FRAME_ORIGINS,
  STRIPE_JS_ORIGIN,
} from "~/lib/stripe/stripe-js";

import { CARD_UPDATE_PATH } from "~/lib/email/constants";

import { SECURITY_HEADERS } from "./header-set";
import { INLINE_STYLE_HASHES } from "./inline-styles";

const SITE = {
  sources: {
    script: [TURNSTILE_ORIGIN],
    frame: [TURNSTILE_ORIGIN],
    img: ["data:"],
  },
  styleHashes: INLINE_STYLE_HASHES,
  styleAttributesInline: true,
  cloudflareWebAnalytics: true,
  // The post players a page may frame, loaded only on the reader's click; `embeds` delegates their features in Permissions-Policy.
  embeds: true,
  formTargets: [
    "https://checkout.stripe.com",
    "https://connect.stripe.com",
    "https://marketplace.stripe.com",
    "https://dashboard.stripe.com",
  ],
  // Enforced: a string never reaches an injection sink, and only the shared policy names exist.
  trustedTypes: TRUSTED_TYPES_NAMES,
} as const;

/** The customer page, which takes a payment on the merchant's PaymentIntent with Stripe.js. */
const PAY_PAGE = new RegExp(`^${CARD_UPDATE_PATH}/[^/]+/?$`);

/** What Stripe.js and the Payment Element need on that page, per Stripe's CSP guide. */
const STRIPE_JS_SOURCES = {
  script: [STRIPE_JS_ORIGIN],
  frame: STRIPE_JS_FRAME_ORIGINS,
  connect: [STRIPE_API_ORIGIN],
} as const;

/** The sources of one response: the site's, plus Stripe.js's on the customer page only. */
function sourcesFor(pathname: string) {
  if (!PAY_PAGE.test(pathname)) return SITE.sources;
  return {
    ...SITE.sources,
    script: [...SITE.sources.script, ...STRIPE_JS_SOURCES.script],
    frame: [...SITE.sources.frame, ...STRIPE_JS_SOURCES.frame],
    connect: STRIPE_JS_SOURCES.connect,
  };
}

/** Route headers are kept. A Report-Only policy is staged beside the enforced one, and a stored page gets a fresh
 *  nonce per reader. */
export const { withSecurityHeaders } = pageSecurity({
  set: SECURITY_HEADERS,
  policy: ({ nonce, url }) => ({
    ...SITE,
    sources: sourcesFor(url.pathname),
    ...(nonce ? { nonce } : {}),
  }),
  staged: { denyUnlisted: true },
  renew: true,
});
