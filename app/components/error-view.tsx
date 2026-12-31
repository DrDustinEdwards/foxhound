import { isRouteErrorResponse } from "react-router";
import { ErrorPage } from "capsomer/react/error-page";
import { ButtonLink } from "capsomer/react/link";
import { copyright } from "capsomer/behavior/family-footer";

import { errorDetails } from "~/lib/errors/boundary-message";
import "~/error-page.css";

import { headerLogo } from "./header-logo";

// Kept out of root.tsx, which tests cannot import (app.css, ?url font assets, D1 through lib/theme.server).

// Not Capsomer's SiteHeader: with nothing to hold, it still renders a phone Menu button that does nothing.
// Reads no loader data, so ErrorPage can take it as siteHeader.
export function ErrorBar() {
  const logo = headerLogo();
  return (
    <header className="fh-error-view-row fh-error-bar">
      <a href={logo.href} aria-label={logo.label} className="fh-error-view-link">
        {logo.wordmark}
      </a>
    </header>
  );
}

export function ErrorFooter() {
  return (
    <footer className="fh-error-view-footer fh-center fh-small fh-quiet">
      {copyright("Foxhound")}, part of Foxing LLC.
    </footer>
  );
}

// A non-404 shows the message a route threw with data() (the demo's read-only 405), else the status text.
export const HOME_LABEL = "Go home";
export function errorWords(error: unknown, isDev: boolean): { title: string; text: string } {
  if (isRouteErrorResponse(error) && error.status === 404) {
    return {
      title: "Page Not Found",
      text: "Nothing is at this address.",
    };
  }
  return { title: "Something Went Wrong", text: errorDetails(error, isDev) };
}

// A server error also offers the dashboard; a 404 offers only Go home.
export function errorActions() {
  return <ButtonLink href="/recovery/dashboard">Go to dashboard</ButtonLink>;
}

// 410 is a deleted post's tombstone (site-api's tombstoned() in workers/app.ts): a deliberate
// editorial act, so ErrorPage draws its gone page with one way out, the blog, and no retry.
const GONE = { href: "/blog", label: "Read the blog" };

// The ErrorBoundary of the marketing layout's catch-all route and the blog post route, so the page
// keeps the site's header and footer. The layout already renders the one main, so ErrorPage is a div.
export function MarketingError({ error }: { error: unknown }) {
  const status = isRouteErrorResponse(error) ? error.status : null;
  const words =
    status === 410 ? { title: "This Page Was Taken Down" } : errorWords(error, import.meta.env.DEV);
  return (
    <div className="fh-cap fh-error-page" data-cap-site="foxhound" data-family="amber">
      <ErrorPage
        as="div"
        error={error}
        home="/"
        {...words}
        homeLabel={HOME_LABEL}
        gone={GONE}
        actions={status === 410 || status === 404 ? undefined : errorActions()}
        dev={import.meta.env.DEV}
      />
    </div>
  );
}
