import type { SpeculationOptions } from "@dustinedwards/site-runtime/prefetch";

// Public pages do not hydrate, so Chrome and Edge read these prefetch rules from /speculation-rules.json.
// site-runtime already skips /admin, /api, /auth, /logout, files and query links. These prefixes add the signed-in
// app, every GET that acts (demo entries set the cookie, token routes unsubscribe or record, OAuth and Stripe
// returns exchange a code), and the sign-in, consent and audit flows.
export const SPECULATION_OPTIONS: SpeculationOptions = {
  exclude: [
    "/console",
    "/setup",
    "/recovery",
    "/disputes",
    "/intelligence",
    "/billing",
    "/settings",
    "/help",
    "/demos/",
    "/demo",
    "/connect",
    "/audit/",
    "/oauth",
    "/invite",
    "/u",
    "/p",
    "/e",
    "/login",
    "/signup",
    "/passkey",
    "/sign-in",
    "/marketing",
    "/mcp",
  ],
};
