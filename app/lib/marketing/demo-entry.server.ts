import { redirect } from "react-router";

import { ensureDemoSeeded } from "~/lib/demo/seed";
import { setDemoCookieHeader } from "~/lib/demo/session";

// The one allow-list of demo redirect targets, so a target is never built from a request. Seeding and the demo
// cookie (the seeded account's AI firewall) live in lib/demo/.
const DEMO_ENTRY_TARGETS = {
  dashboard: "/console",
  recovery: "/recovery/dashboard",
  disputes: "/disputes/dashboard",
  intelligence: "/intelligence/dashboard",
} as const;

export type DemoEntryProduct = keyof typeof DEMO_ENTRY_TARGETS;

export function isDemoEntryProduct(name: string): name is DemoEntryProduct {
  return Object.hasOwn(DEMO_ENTRY_TARGETS, name);
}

/** Seeding is idempotent; the demo cookie is read-only. */
export async function enterDemo(env: Env, product: DemoEntryProduct) {
  await ensureDemoSeeded(env);
  return redirect(DEMO_ENTRY_TARGETS[product], {
    headers: { "Set-Cookie": setDemoCookieHeader() },
  });
}
