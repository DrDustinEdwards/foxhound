import { PRIVATE_PAGE_HEADERS } from "@dustinedwards/site-runtime/edge-cache";
import { Outlet } from "react-router";

import { Footer } from "~/components/footer";
import { noindexHeader } from "~/lib/seo/noindex";

import type { Route } from "./+types/auth";

// Hydrates: this page has client logic (root.tsx renders <Scripts/> only for a route that says so).
export const handle = { hydrate: true, privatePage: true };

// The sign-in pages sit outside the marketing shell: no site nav or home logo (there is no header, so no theme toggle), and the footer's auth variant adds Privacy and Terms for review before signup. No loader: an anonymous visitor costs no database read.
// The sign-in pages are not for search results (each page's meta says so too). Drawn for one reader and kept out of Web Analytics (site-runtime PRIVATE_PAGE_HEADERS); the children inherit it.
export const headers = () => PRIVATE_PAGE_HEADERS;

export const middleware: Route.MiddlewareFunction[] = [noindexHeader];

export default function AuthLayout() {
  return (
    <div className="fh-page-frame fh-text">
      <main className="fh-auth-block">
        <Outlet />
      </main>
      <Footer variant="auth" />
    </div>
  );
}
