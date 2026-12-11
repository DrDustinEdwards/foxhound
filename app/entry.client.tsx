// The React entry, as React Router's default, with the page started first (site-runtime ./page-client): the Trusted
// Types default policy and INP reporting. /site.js starts it too; only the first call does anything.
import { startPage } from "@dustinedwards/site-runtime/page-client";
import { startTransition, StrictMode } from "react";
import { hydrateRoot } from "react-dom/client";
import { HydratedRouter } from "react-router/dom";

import { installStripeTrustedTypes } from "~/lib/stripe/stripe-js";

// First, because startPage() keeps a default policy that is already there: the policy site-runtime makes, with
// Stripe.js's own origins allowed for script addresses, which /p/:token's Payment Element needs. The page's
// Content-Security-Policy still names js.stripe.com only on that route.
installStripeTrustedTypes();
startPage();

startTransition(() => {
  hydrateRoot(
    document,
    <StrictMode>
      <HydratedRouter />
    </StrictMode>,
  );
});
