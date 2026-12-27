import { CSP_REPORT_PATH } from "@dustinedwards/site-runtime/csp";
import {
  callerScript,
  defaultRules,
  escapedReport,
} from "@dustinedwards/site-runtime/trusted-types";

import type { PayElementsOptions } from "~/lib/card-update/one-time.server";

import { STRIPE_API_VERSION } from "./constants";

// Stripe.js for /p/:token on a failed one-time payment. It is always loaded from js.stripe.com, never bundled, and at
// the release named for the API version (docs.stripe.com/js/including,
// docs.stripe.com/payments/accept-a-payment).

export const STRIPE_JS_ORIGIN = "https://js.stripe.com";
/** Stripe's CSP guide also lists https://*.js.stripe.com for performance; this site's policy builder refuses a
 *  wildcard host, and js.stripe.com alone works. Redirecting methods (3D Secure) are framed from hooks. */
export const STRIPE_JS_FRAME_ORIGINS = [STRIPE_JS_ORIGIN, "https://hooks.stripe.com"] as const;
export const STRIPE_API_ORIGIN = "https://api.stripe.com";

/** The release the pinned API version belongs to: "2026-12-16.endive" is Stripe.js "endive". */
const RELEASE = STRIPE_API_VERSION.split(".")[1];
export const STRIPE_JS_URL = `${STRIPE_JS_ORIGIN}/${RELEASE}/stripe.js`;

/** Stripe's Trusted Types allowance (docs.stripe.com/security/guide). */
const STRIPE_JS_SCRIPT_ORIGIN = /^https:\/\/([a-z0-9-]+\.)?js\.stripe\.com$/;

export function isStripeJsScriptUrl(url: string): boolean {
  try {
    return STRIPE_JS_SCRIPT_ORIGIN.test(new URL(url).origin);
  } catch {
    return false;
  }
}

/** The default policy, also allowing Stripe.js's script addresses since it adds scripts of its own. Call before
 *  startPage(), which keeps an existing default policy. */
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

/** A failed script is forgotten, so the next mount tries again. */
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
