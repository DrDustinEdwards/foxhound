// Which integration or listing sent a signup. A link there carries ?via=<source>; the first one a browser follows is
// kept in a first-party cookie and written on the user it signs up.

import { privateRender } from "@dustinedwards/site-runtime/edge-cache";
import { cookiePairs } from "@dustinedwards/site-runtime/headers";

import { setHostCookie } from "~/lib/http/cookies";

/** Every place a signup can be tagged with. A new integration adds its line here before its listing is submitted. */
export const SIGNUP_SOURCES = {
  "chrome-extension": "Chrome extension",
  "chrome-store": "Chrome Web Store",
  "edge-extension": "Edge extension",
  "edge-store": "Edge Add-ons",
  "firefox-extension": "Firefox extension",
  "firefox-store": "Firefox Add-ons",
  woocommerce: "WooCommerce plugin",
  "wordpress-org": "WordPress.org",
  zapier: "Zapier",
  slack: "Slack",
  intercom: "Intercom",
  zendesk: "Zendesk",
  emdash: "EmDash",
  "stripe-marketplace": "Stripe App Marketplace",
  claude: "Claude connector",
  grok: "Grok",
  mcp: "Another MCP client",
} as const;

export type SignupSource = keyof typeof SIGNUP_SOURCES;

export const VIA_PARAM = "via";
export const VIA_COOKIE = "__Host-fh_via";
const VIA_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

export function isSignupSource(value: unknown): value is SignupSource {
  return typeof value === "string" && Object.hasOwn(SIGNUP_SOURCES, value);
}

/** Which app is asking to connect over MCP, from the host of its metadata document or redirect: its own name is only
 *  its claim. A Claude directory listing and a hand-added Claude connector look the same here. */
export function sourceOfMcpClient(url: string): SignupSource {
  const host = URL.parse(url)?.hostname ?? "";
  if (host === "claude.ai" || host === "claude.com") return "claude";
  return host === "grok.com" ? "grok" : "mcp";
}

/** The source this browser arrived from, from the __Host- cookie only. */
export function viaOf(request: Request): SignupSource | null {
  const value = cookiePairs(request).find(([name]) => name === VIA_COOKIE)?.[1];
  return isSignupSource(value) ? value : null;
}

/** The response with the cookie set, when this is a page read naming a source and the browser holds none yet. */
export function rememberVia(request: Request, response: Response): Response {
  if (request.method !== "GET") return response;
  const via = new URL(request.url).searchParams.get(VIA_PARAM);
  if (!isSignupSource(via) || viaOf(request)) return response;
  const tagged = privateRender(new Response(response.body, response));
  tagged.headers.append("Set-Cookie", setHostCookie(VIA_COOKIE, via, VIA_MAX_AGE_SECONDS));
  tagged.headers.append("Cache-Control", "no-transform");
  return tagged;
}
