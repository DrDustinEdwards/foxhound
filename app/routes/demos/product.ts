import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { enterDemo, isDemoEntryProduct } from "~/lib/marketing/demo-entry.server";

import type { Route } from "./+types/product";

// A real GET link into the demo; robots.txt keeps crawlers out of /demos/. A product demo-entry.server.ts does not list is a 404.
export async function loader({ params, context }: Route.LoaderArgs) {
  if (!isDemoEntryProduct(params.product)) throw new Response("Not Found", { status: 404 });
  const { env } = context.get(cloudflareContext);
  return enterDemo(env, params.product);
}
