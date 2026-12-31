import { describe, expect, it } from "vitest";

import { COLUMNS } from "~/components/footer";
import { NAV_LINKS } from "~/components/header";
import { renderHeaderLink } from "~/components/site-header";
import { DOC_GUIDES } from "~/lib/marketing/docs-content";
import { MARKETING_PILL_ITEMS, PLATFORM_LINKS, PRODUCT_MANIFEST } from "~/lib/nav/manifest";

import { findByFile, routePaths, ROUTES } from "./helpers/route-paths";

// Every nav href (app manifest, marketing header, footer, section pill) exists in routes.ts, and every
// app-shell route has a manifest entry.

// Routes intentionally absent from the nav manifest: reached by redirect or
// one-time flow, never a persistent switcher/platform-link destination.
const NAV_EXCLUDED_ROUTES = new Set([
  "/setup", // reached from the "Recovery is off" bar until recovery is on
  "/open", // where a link about one account lands; it redirects or offers the account switch
  "/recovery/payments/export.csv", // CSV download resource route, not a nav destination
]);

// Wordmark home link and the auth-state CTAs.
const HEADER_STATIC_LINKS = ["/", "/login", "/audit", "/console"];

const LINK_SOURCES: [string, string[]][] = [
  [
    "product manifest",
    Object.values(PRODUCT_MANIFEST).flatMap((p) => [p.href, ...p.links.map((l) => l.to)]),
  ],
  ["platform links", PLATFORM_LINKS.map((l) => l.to)],
  ["marketing header nav", NAV_LINKS.map((l) => l.to)],
  ["marketing header static and CTA links", HEADER_STATIC_LINKS],
  [
    "footer columns",
    COLUMNS.flatMap((c) => c.links.map((l) => l.to))
      .filter((to) => !to.startsWith("https://"))
      // A guide is one :slug route, so it is checked against the guides themselves.
      .map((to) => to.split("#")[0]!)
      .filter((to) => !DOC_GUIDES.some((guide) => to === `/docs/${guide.slug}`)),
  ],
  ["section pill", MARKETING_PILL_ITEMS.map((i) => i.to)],
];

describe("nav links match routes.ts", () => {
  const realPaths = routePaths();

  it.each(LINK_SOURCES)("every %s href is a real route", (_source, hrefs) => {
    expect(hrefs.length).toBeGreaterThan(0);
    expect(hrefs.filter((to) => !realPaths.has(to))).toEqual([]);
  });

  it("every real app-shell route (minus admin, dynamic segments, and the explicit onboarding exclusion) has a manifest entry", () => {
    const appShellNode = findByFile(ROUTES, "./layouts/app-shell.tsx");
    expect(appShellNode).not.toBeNull();

    const candidatePaths = [...routePaths(appShellNode!.children ?? [])].filter(
      (p) => !p.includes(":"),
    );
    // Sanity: this must actually be walking something, or the assertions
    // below pass vacuously if app-shell.tsx ever gets renamed.
    expect(candidatePaths.length).toBeGreaterThan(5);

    const manifestPaths = new Set([...LINK_SOURCES[0][1], ...LINK_SOURCES[1][1]]);
    const missing = candidatePaths.filter(
      (p) => !NAV_EXCLUDED_ROUTES.has(p) && !manifestPaths.has(p),
    );
    expect(
      missing,
      "real app-shell routes with no manifest entry (add each, or add it to NAV_EXCLUDED_ROUTES with a reason)",
    ).toEqual([]);
  });
});

// Access signs an admin in on the /admin page itself and does not cover /admin.data, so a client-side link answers 404.
describe("the account menu's Admin link", () => {
  it("is a plain anchor, loading the whole page", () => {
    expect(renderHeaderLink({ href: "/admin", children: "Admin" }).type).toBe("a");
    expect(renderHeaderLink({ href: "/settings", children: "Settings" }).type).not.toBe("a");
  });
});
