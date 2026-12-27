import { redirect } from "react-router";

import type { Route } from "./+types/product-home";

// A product typed bare (/disputes, /recovery, /intelligence): each product's home is its /dashboard, and nothing
// lives at the bare path, so a typed or remembered URL would otherwise be the 404 page. The dashboard's own
// app-shell middleware decides who may see it, so this needs no session. The target comes from this fixed list,
// never from the request.

const PRODUCT_HOMES: Readonly<Record<string, string>> = {
  "/disputes": "/disputes/dashboard",
  "/recovery": "/recovery/dashboard",
  "/intelligence": "/intelligence/dashboard",
};

/** The audit had two public pages until they became one. The old address is in search results, so it moves for good. */
const AUDIT_OLD_PATH = "/product/audit";

export function loader({ request }: Route.LoaderArgs) {
  const path = new URL(request.url).pathname.replace(/\/+$/, "");
  if (path === AUDIT_OLD_PATH) return redirect("/audit", 301);
  const home = PRODUCT_HOMES[path];
  if (!home) throw new Response("Not Found", { status: 404 });
  return redirect(home);
}
