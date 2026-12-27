import { standardFiles } from "@drdustinedwards/site-helpers/files";

import { INDEXNOW_KEY } from "~/lib/seo/indexnow-key";
import { SITE_ORIGIN } from "~/lib/seo/jsonld";
import { SUPPORT_EMAIL } from "~/lib/constants";

// Every authenticated or sensitive path; everything else is crawlable.
export const DISALLOW_PATHS = [
  "/console",
  "/setup",
  // Exact paths only: /audit itself is marketing.
  "/audit/dashboard",
  "/audit/connect",
  "/audit/callback",
  "/audit/results",
  "/recovery/",
  "/disputes/",
  "/intelligence/",
  // The demo entries set the demo cookie and redirect into the app; /demos itself (no slash) stays open.
  "/demos/",
  "/billing",
  "/settings",
  "/help",
  "/login",
  "/signup",
  "/passkey",
  "/sign-in/",
  "/email/confirm",
  "/connect",
  "/invite",
  "/u/",
  "/p/",
  "/e/",
  "/webhooks/",
  "/admin",
  "/api/",
  "/auth/",
  // OAuth consent, never a destination.
  "/oauth/",
  // POST-only, so a crawl can only collect a 405.
  "/mcp",
];

// Prelum's default bot policy (training crawlers allowed so they reach Cloudflare's Pay Per Crawl price,
// Bytespider denied). Every named group repeats DISALLOW_PATHS: a crawler matching a named group uses ONLY it.
export const siteFiles = standardFiles({
  origin: SITE_ORIGIN,
  disallow: DISALLOW_PATHS,
  robots: { notes: [] },
  ai: { name: "Foxhound", contact: SUPPORT_EMAIL },
  manifest: { name: "Foxhound", themeColor: "#f0b429", backgroundColor: "#111210" },
  indexNowKey: INDEXNOW_KEY,
});
