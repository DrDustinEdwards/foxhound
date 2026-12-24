// First, before any module that builds a Zod schema: React Router evaluates the route modules ahead of entry.client's
// startPage(), and Zod's caught new Function("") probe is a Trusted Types violation under the enforced policy.
import "@dustinedwards/site-runtime/zod-jitless";
import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useLocation,
  useRouteLoaderData,
} from "react-router";

import { iconLinks } from "@drdustinedwards/site-helpers/icons";
import type { Route } from "./+types/root";
import { ErrorPage } from "capsomer/react/error-page";
import { markup } from "capsomer/behavior/trusted-html";
import { colorSchemeContent } from "capsomer/theme-server";
import { LinkPrefetch } from "capsomer/react/link";
import { AmberInkFilters } from "./components/amber-ink";
import "./app.css";
import "./app-parts.css";
// After app.css, which declares the layer order.
import "./amber-ink.css";
import { SITE_SCRIPT } from "virtual:islands";
import {
  ErrorBar,
  ErrorFooter,
  errorActions,
  HOME_LABEL,
  errorWords,
} from "./components/error-view";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { useNonce } from "@dustinedwards/site-runtime/nonce";
import { AGENT_SEARCH_META, BEACON_SCRIPT } from "./lib/web-analytics";
import { PRELOADS } from "./lib/preloads";
import { DEFAULT_THEME, SYSTEM_THEME_SCRIPT } from "./lib/theme";
import { usePageHydrates, usePrivatePage } from "./lib/page-hydrates";
import { resolveThemeForRequest } from "./lib/theme.server";
import { isAdminPath } from "./lib/nav/paths";

export function meta({ error }: Route.MetaArgs) {
  return [{ title: error ? `${errorWords(error, false).title} | Foxhound` : "Foxhound" }];
}

// The font preloads, also sent as the Early Hints `Link` header (lib/preloads.ts).
export const links: Route.LinksFunction = () => [...iconLinks(), ...PRELOADS.links];

// Theme read once at the root so <html data-theme> is right on the first byte; with no stored choice (null) the page is written dark and SYSTEM_THEME_SCRIPT turns it light before the first paint for a reader whose system is light. resolveThemeForRequest, not the cookie reader: a signed-in merchant's stored accounts.theme must win here, or a new device would flash the default. Anonymous requests touch no DB.
export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  return { theme: await resolveThemeForRequest(env, request, context) };
}

// Paths that act on a GET, so a hovered link never prefetches them (a prefetch runs the loader),
// beyond the family's NEVER_PREFETCH that capsomer/react/link already skips: the demo entries
// seed the demo and set its cookie, /demo/exit clears it, the token routes unsubscribe, finish a
// card update, record an engagement or accept an invite, and the OAuth returns exchange a code.
// /admin/view-as/stop ends a view-as session.
const NO_PREFETCH = [
  "/demos/:product",
  "/demo/exit",
  "/u/:token",
  "/p/:token",
  "/e",
  "/invite/:token",
  "/stripe-app/installed",
  "/audit/callback",
  "/admin/view-as",
];

export function Layout({ children }: { children: React.ReactNode }) {
  // useRouteLoaderData (not useLoaderData) so an error boundary rendered
  // before the root loader resolves still gets a safe default instead of
  // throwing.
  const data = useRouteLoaderData<typeof loader>("root");
  const theme = data?.theme ?? null;
  // The render's nonce (site-runtime ./nonce, from ./react-entry), the one the policy names: never loader data, where a
  // stored page would hand every reader the value it was rendered with.
  const nonce = useNonce();

  const hydrates = usePageHydrates();
  const privatePage = usePrivatePage();
  const { pathname } = useLocation();

  // data-family="amber" and data-cap-site="foxhound" put Capsomer's Foxhound entry (the amber accents
  // and its links' line on hover) in Capsomer's lowest layer (capbase) for the whole page, so a link
  // outside a .fh-cap wrapper is Foxhound's link. Foxhound's own unlayered :root tokens still win where
  // they share a name. The admin has its own look (app/admin.css), so it takes no site.
  const admin = isAdminPath(pathname);
  return (
    <html
      lang="en"
      data-theme={theme ?? DEFAULT_THEME}
      // SYSTEM_THEME_SCRIPT may have changed data-theme before React saw the page.
      suppressHydrationWarning
      data-family="amber"
      data-cap-site={admin ? undefined : "foxhound"}
      className="fh-root-block"
    >
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="text-scale" content="scale" />
        {/* The canvas the browser paints before the CSS arrives, in the same theme. */}
        <meta name="color-scheme" content={colorSchemeContent(theme)} />
        {theme ? null : (
          <script
            nonce={nonce}
            suppressHydrationWarning
            dangerouslySetInnerHTML={markup(SYSTEM_THEME_SCRIPT)}
          />
        )}
        {/* DEV ONLY. style-src has no 'unsafe-inline' for elements, and Vite's dev client injects every
            stylesheet as an inline style element; it copies the nonce from this meta onto each. Production
            serves CSS as <link> files. */}
        {import.meta.env.DEV ? <meta property="csp-nonce" nonce={nonce} /> : null}
        {/* The feed, advertised site-wide. Relative, since this element has no env access; it resolves the same for every feed reader. */}
        <link rel="alternate" type="application/rss+xml" href="/feed.rss" />
        <Meta />
        <Links />
        {/* Every page leaves with no-transform (workers/app.ts), so Cloudflare adds neither of these and a public page
            writes them itself: the Search for Agents lines and the Web Analytics beacon. A private page has neither. */}
        {privatePage ? null : AGENT_SEARCH_META.map((line) => <meta key={line.name} {...line} />)}
        {privatePage ? null : <script {...BEACON_SCRIPT} nonce={nonce} suppressHydrationWarning />}
      </head>
      <body className="fh-root-block-2">
        <LinkPrefetch exclude={NO_PREFETCH}>{children}</LinkPrefetch>
        {admin ? null : <AmberInkFilters />}
        {hydrates ? (
          <>
            <ScrollRestoration nonce={nonce} />
            <Scripts nonce={nonce} />
          </>
        ) : (
          // Same-origin, so script-src 'self' allows it; the nonce is renewed per reader like every other.
          <script {...SITE_SCRIPT} defer nonce={nonce} />
        )}
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

// Capsomer's error page under Foxhound's wordmark bar (components/error-view.tsx), with dashboard and demo links under its message. A missed address and the blog's 410 never reach here: the marketing layout's catch-all and the blog post route answer them (MarketingError).
export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const routeError = isRouteErrorResponse(error) ? error : null;
  const { title, text } = errorWords(error, import.meta.env.DEV);
  return (
    <div
      className="fh-page-frame fh-cap fh-error-page"
      data-cap-site="foxhound"
      data-family="amber"
    >
      <ErrorPage
        error={error}
        home="/"
        title={title}
        text={text}
        homeLabel={HOME_LABEL}
        className="fh-root-block-3"
        siteHeader={<ErrorBar />}
        siteFooter={<ErrorFooter />}
        actions={routeError?.status === 404 ? undefined : errorActions()}
        dev={import.meta.env.DEV}
      />
    </div>
  );
}
