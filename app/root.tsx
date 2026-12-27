// Must be first: React Router evaluates route modules before entry.client's startPage(), and Zod's new Function("")
// probe would then be a Trusted Types violation.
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
import { DEFAULT_THEME } from "./lib/theme";
import { usePageHydrates, usePrivatePage } from "./lib/page-hydrates";
import { resolveThemeForRequest } from "./lib/theme.server";
import { isAdminPath } from "./lib/nav/paths";

export function meta({ error }: Route.MetaArgs) {
  return [{ title: error ? `${errorWords(error, false).title} | Foxhound` : "Foxhound" }];
}

// Also sent as the Early Hints `Link` header (lib/preloads.ts).
export const links: Route.LinksFunction = () => [...iconLinks(), ...PRELOADS.links];

// Read once at the root so <html data-theme> is right on the first byte and a signed-in merchant's stored theme never flashes the default. Anonymous requests touch no DB.
export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  return { theme: await resolveThemeForRequest(env, request, context) };
}

// Paths that act on a GET (a prefetch runs the loader), beyond Capsomer's NEVER_PREFETCH: demo entry and exit, token
// routes, OAuth returns and /admin/view-as/stop.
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
  // useRouteLoaderData so an error boundary rendered before the root loader resolves gets a default, not a throw.
  const data = useRouteLoaderData<typeof loader>("root");
  const theme = data?.theme ?? null;
  // The render's nonce, never loader data: a stored page would hand every reader the value it was rendered with.
  const nonce = useNonce();

  const hydrates = usePageHydrates();
  const privatePage = usePrivatePage();
  const { pathname } = useLocation();

  // data-family and data-cap-site put Capsomer's Foxhound accents and links in its lowest layer for the whole page, so
  // links outside .fh-cap are Foxhound's too. The admin has its own look.
  const admin = isAdminPath(pathname);
  return (
    <html
      lang="en"
      data-theme={theme ?? DEFAULT_THEME}
      data-family="amber"
      data-cap-site={admin ? undefined : "foxhound"}
      className="fh-root-block"
    >
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="text-scale" content="scale" />
        {/* The canvas the browser paints before the CSS arrives, in the same theme. */}
        <meta name="color-scheme" content={colorSchemeContent(theme ?? DEFAULT_THEME)} />
        {/* DEV ONLY: Vite's dev client injects inline style elements and copies the nonce from this meta onto each. */}
        {import.meta.env.DEV ? <meta property="csp-nonce" nonce={nonce} /> : null}
        {/* Relative: this element has no env access. */}
        <link rel="alternate" type="application/rss+xml" href="/feed.rss" />
        <Meta />
        <Links />
        {/* Every page leaves with no-transform (workers/app.ts), so a public page writes these itself. */}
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
          // Same-origin, so script-src 'self' allows it.
          <script {...SITE_SCRIPT} defer nonce={nonce} />
        )}
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

// Capsomer's error page under Foxhound's wordmark bar. A missed address and the blog's 410 never reach here: MarketingError answers them.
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
