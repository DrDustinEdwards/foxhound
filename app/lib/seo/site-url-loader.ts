import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import type { RouterContextProvider } from "react-router";

import { siteUrl } from "~/lib/seo/jsonld";

// Its own module, so readers of jsonld's constants do not load the context.
export function siteUrlLoader({ context }: { context: Readonly<RouterContextProvider> }) {
  const { env } = context.get(cloudflareContext);
  return { siteUrl: siteUrl(env) };
}
