// The Billing exempt list at its own address: the Merchants page filtered, with its action and page.
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { loadMerchantsPage } from "~/lib/admin/merchants-page.server";
import type { AdminHandle } from "~/lib/admin/page";

import type { Route } from "./+types/billing-exempt";
import { noindexMeta } from "~/lib/seo/noindex";

export { action, default } from "./index";

export const meta = noindexMeta("Billing exempt merchants - Foxhound admin");

// The menu's page name; the list's tab says which list.
export const handle: AdminHandle = { page: "Merchants" };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  return loadMerchantsPage(env, request, "billing-exempt");
}
