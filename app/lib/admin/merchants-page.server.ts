import { getDb } from "~/db";
import { PAUSE_REASON_BRAKE } from "~/lib/admin/brake";
import { MERCHANT_VIEWS, merchantsInView, type MerchantView } from "~/lib/admin/merchants";
import { getMerchantFigures, listAdminMerchants } from "~/lib/admin/merchants.server";

/** The three addresses (routes.ts) share one route module; the address says which list. */
export async function loadMerchantsPage(env: Env, request: Request) {
  const db = getDb(env);
  const { pathname, searchParams } = new URL(request.url);
  const view = MERCHANT_VIEWS.find((v) => v.path === pathname)?.view ?? "all";
  const [all, figures] = await Promise.all([
    listAdminMerchants(db),
    view === "all" ? getMerchantFigures(db, Date.now()) : Promise.resolve(null),
  ]);
  const merchants = merchantsInView(all, view);
  const paused = merchantsInView(all, "paused");
  const counts: Record<MerchantView, number> = {
    all: all.length,
    paused: paused.length,
    "billing-exempt": merchantsInView(all, "billing-exempt").length,
  };
  // ?cancel=<id> opens the confirm page for a merchant that can still be
  // canceled. An unknown or already canceled one opens nothing, so a stale link
  // lands on the table rather than on a confirmation of nothing.
  const asked = searchParams.get("cancel");
  const live = all.find((m) => m.id === asked && !m.cancelledAt);
  return {
    view,
    merchants,
    counts,
    // The Paused list's share the brake holds: exactly what its Release
    // resumes.
    brakePaused: paused.filter((m) => m.pauseReason === PAUSE_REASON_BRAKE).length,
    figures,
    confirmCancel: live ? { id: live.id, name: live.name } : null,
  };
}
