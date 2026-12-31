// Which integration or listing sent a signup. A link there carries ?via=<source>; the first one a browser follows is
// kept in a first-party cookie and written on the user it signs up.

import { signupVia } from "@dustinedwards/site-runtime/signup-source";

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
const COOKIE = "fh_via";
export const VIA_COOKIE = `__Host-${COOKIE}`;

/** The ?via= cookie: the worker's `remember` sets it on the first integration link a browser follows. */
export const integrationVia = signupVia(SIGNUP_SOURCES, COOKIE);

export const isSignupSource: (value: unknown) => value is SignupSource = integrationVia.isSource;

/** Which app is asking to connect over MCP, from the host of its metadata document or redirect: its own name is only
 *  its claim. A Claude directory listing and a hand-added Claude connector look the same here. */
export function sourceOfMcpClient(url: string): SignupSource {
  const host = URL.parse(url)?.hostname ?? "";
  if (host === "claude.ai" || host === "claude.com") return "claude";
  return host === "grok.com" ? "grok" : "mcp";
}

/** The source this browser arrived from, from the __Host- cookie only. */
export const viaOf: (request: Request) => SignupSource | null = integrationVia.held;
