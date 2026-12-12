// Foxhound's Content-Security-Policy source list; the header set, merge, Report-Only stage and nonce come from
// site-runtime (header-set.ts, pageSecurity, workers/app.ts).
//  - script-src carries a per-request nonce: React Router's inline module scripts need it. JSON-LD needs none.
//    A stored edge page gets a fresh nonce per reader (renewNonce), so no two readers share one.
//  - style-src has no 'unsafe-inline' for elements; style="" attributes are allowed (style-src-attr), and the
//    two inline <style> elements are trusted by hash (inline-styles.ts).
//  - form-action is 'self' plus the Stripe origins a native POST redirects to: Checkout, Connect, the Marketplace
//    install link (/connect before hydration or with no JS), and the Dashboard, where the Stripe App's approve
//    page (/stripe-app/authorize) and the held-install page (/stripe-app/installed) send the person back. A POST
//    that redirects is a form navigation, which Chromium checks against form-action and cancels outside it. Pass
//    the same `formTargets` to site-runtime's checkSecurityHeaders.
//  - No external origins except Cloudflare's own: Turnstile (script and frame) and the Web Analytics beacon
//    (reports to this origin's /cdn-cgi/rum, so connect-src stays 'self'). Fonts are self-hosted. The ONE
//    exception is the customer page /p/:token, which mounts Stripe's Payment Element for a failed one-time
//    payment: only there, script-src, frame-src and connect-src also name Stripe.js's origins
//    (docs.stripe.com/security/guide, "Content Security Policy", Stripe.js), see STRIPE_JS_SOURCES below. No other route has
//    js.stripe.com.
//  - frame-src is Turnstile (the builder adds 'self').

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

/** What Stripe.js and the Payment Element need on that page, per Stripe's CSP guide. Stripe.js is a script from js.stripe.com (and its sibling origins), frames the element and 3D Secure from them and hooks.stripe.com, and calls api.stripe.com. */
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

/** The security set on any response, the route's own headers kept, with the policy carrying the page's nonce
 *  and, beside it, the Report-Only policy the registry entry stages. A stored page gets a fresh nonce per reader. */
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
