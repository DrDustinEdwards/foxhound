import { CSP_REPORT_PATH } from "@dustinedwards/site-runtime/csp";
import {
  callerScript,
  defaultRules,
  escapedReport,
} from "@dustinedwards/site-runtime/trusted-types";

import type { PayElementsOptions } from "~/lib/card-update/one-time.server";

import { STRIPE_API_VERSION } from "./constants";

// Stripe.js and the Payment Element, for the one page that uses them (/p/:token for a failed one-time payment).
// docs.stripe.com/js/including: Stripe.js is always loaded from js.stripe.com, never bundled or self-hosted, and
// docs.stripe.com/payments/accept-a-payment (Elements) loads the release named for the API version. No npm package.

/** Stripe.js is served from here only. */
export const STRIPE_JS_ORIGIN = "https://js.stripe.com";
/**
 * What the Payment Element frames. Stripe's CSP guide also lists https://*.js.stripe.com, "to improve performance by
 * starting frames on different origins, where possible"; this site's policy builder refuses a wildcard host, and
 * Stripe.js works from js.stripe.com alone. A payment method that redirects (3D Secure) is framed from hooks.
 */
export const STRIPE_JS_FRAME_ORIGINS = [STRIPE_JS_ORIGIN, "https://hooks.stripe.com"] as const;
export const STRIPE_API_ORIGIN = "https://api.stripe.com";

/** The release the pinned API version belongs to: "2026-11-18.endive" is Stripe.js "endive". */
const RELEASE = STRIPE_API_VERSION.split(".")[1];
export const STRIPE_JS_URL = `${STRIPE_JS_ORIGIN}/${RELEASE}/stripe.js`;

/** Stripe's own allowance for Trusted Types (docs.stripe.com/security/guide): a script from js.stripe.com or one of its subdomains. */
const STRIPE_JS_SCRIPT_ORIGIN = /^https:\/\/([a-z0-9-]+\.)?js\.stripe\.com$/;

/** True for a script address on Stripe.js's own origins. */
export function isStripeJsScriptUrl(url: string): boolean {
  try {
    return STRIPE_JS_SCRIPT_ORIGIN.test(new URL(url).origin);
  } catch {
    return false;
  }
}

/**
 * The page's Trusted Types default policy, with Stripe.js's origins allowed for script addresses, on top of
 * site-runtime's rules (same-origin only). Stripe.js adds scripts of its own, and the page's policy otherwise
 * refuses them. Call it before startPage(), which keeps a default policy already there. Escaped markup is reported
 * as site-runtime's own policy reports it. Does nothing where the browser has no Trusted Types.
 */
export function installStripeTrustedTypes(): void {
  const factory = (globalThis as { trustedTypes?: TrustedTypesFactory }).trustedTypes;
  if (!factory || factory.defaultPolicy) return;
  const sent = new Set<string>();
  const report = (sink: string) => {
    const caller = callerScript(new Error().stack);
    const key = `${sink} ${caller?.url ?? ""}`;
    if (sent.has(key) || sent.size >= 20) return;
    sent.add(key);
    const body = JSON.stringify(escapedReport(sink, location.href, caller));
    navigator.sendBeacon(CSP_REPORT_PATH, new Blob([body], { type: "application/reports+json" }));
  };
  const rules = defaultRules(report, location.origin);
  factory.createPolicy("default", {
    ...rules,
    createScriptURL: (url: string) => (isStripeJsScriptUrl(url) ? url : rules.createScriptURL(url)),
  });
}

/** The part of the browser's Trusted Types this file uses. */
interface TrustedTypesFactory {
  defaultPolicy: unknown;
  createPolicy(name: string, rules: Record<string, unknown>): unknown;
}

/** The part of Stripe.js this page calls: the Payment Element in deferred mode, finished on the server with a
 *  ConfirmationToken (docs.stripe.com/payments/finalize-payments-on-the-server). */
export interface StripeJs {
  elements(options: { mode: "payment" } & PayElementsOptions): StripeElements;
  createConfirmationToken(options: {
    elements: StripeElements;
    params: { return_url: string };
  }): Promise<{ error?: { message?: string }; confirmationToken?: { id: string } }>;
}
export interface StripeElements {
  create(type: "payment", options?: { layout?: "accordion" | "tabs" }): StripePaymentElement;
  /** Checks what the customer entered and collects what the payment method needs; call before making the token. */
  submit(): Promise<{ error?: { message?: string } }>;
}
export interface StripePaymentElement {
  mount(target: HTMLElement): void;
  on(event: "ready" | "loaderror", handler: () => void): void;
  destroy(): void;
}
type StripeFactory = (publishableKey: string) => StripeJs;

let loading: Promise<StripeFactory> | undefined;

/**
 * Stripe.js, added once as a script tag. A script that fails is forgotten, so the next mount tries again rather
 * than waiting on one that never came.
 */
export function loadStripeJs(): Promise<StripeFactory> {
  const ready = (globalThis as { Stripe?: StripeFactory }).Stripe;
  if (ready) return Promise.resolve(ready);
  loading ??= new Promise<StripeFactory>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = STRIPE_JS_URL;
    script.async = true;
    script.onload = () => {
      const factory = (globalThis as { Stripe?: StripeFactory }).Stripe;
      if (factory) resolve(factory);
      else reject(new Error("Stripe.js did not start"));
    };
    script.onerror = () => {
      loading = undefined;
      script.remove();
      reject(new Error("Stripe.js did not load"));
    };
    document.head.appendChild(script);
  });
  return loading;
}
