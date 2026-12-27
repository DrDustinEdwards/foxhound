import { data } from "react-router";

import { MarketingError, errorWords } from "~/components/error-view";

import type { Route } from "./+types/not-found";

// The marketing layout's catch-all: an unclaimed address answers 404 with the site's header and footer. It never redirects: foxhoundapp.com has no internal redirects.

export function loader(): never {
  throw data(null, { status: 404, statusText: "Not Found" });
}

/** A POST to an unknown address is a 404 too, not the 405 a route without an action answers. */
export function action(): never {
  throw data(null, { status: 404, statusText: "Not Found" });
}

export function meta({ error }: Route.MetaArgs) {
  return [{ title: `${errorWords(error, false).title} | Foxhound` }];
}

export default function NotFound() {
  return null;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  return <MarketingError error={error} />;
}
