import { redirect } from "react-router";

import type { Route } from "./+types/product-home";

// A product typed bare (/disputes, /recovery, /intelligence) goes to its /dashboard, whose app-shell middleware decides who may see it. The target comes from this fixed list, never from the request.

const PRODUCT_HOMES: Readonly<Record<string, string>> = {
  "/disputes": "/disputes/dashboard",
  "/recovery": "/recovery/dashboard",
  "/intelligence": "/intelligence/dashboard",
};

/** The audit's old public page, still in search results. */
const AUDIT_OLD_PATH = "/product/audit";

export function loader({ request }: Route.LoaderArgs) {
  const path = new URL(request.url).pathname.replace(/\/+$/, "");
  if (path === AUDIT_OLD_PATH) return redirect("/audit", 301);
  const home = PRODUCT_HOMES[path];
  if (!home) throw new Response("Not Found", { status: 404 });
  return redirect(home);
}
