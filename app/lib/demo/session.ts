import { inArray } from "drizzle-orm";

import type { Db } from "~/db";
import { accounts } from "~/db";
import type { Membership } from "~/lib/auth/account";
import { readCookie } from "@dustinedwards/site-runtime/headers";
import { bare, setHostCookie } from "~/lib/http/cookies";

import {
  DEMO_ACTIVE_ACCOUNT_COOKIE,
  DEMO_BUSINESSES,
  DEMO_SESSION_COOKIE,
  DEMO_SESSION_COOKIE_VALUE,
  type DemoBusiness,
} from "./constants";

// Read-only demo view mode: with the demo cookie and no real session, the app-shell middleware injects a synthetic
// demo membership so the real app routes render demo data.

const DEMO_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 8;

export function hasDemoCookie(request: Request): boolean {
  return readCookie(request, bare(DEMO_SESSION_COOKIE)) === DEMO_SESSION_COOKIE_VALUE;
}

export function setDemoCookieHeader(): string {
  return setHostCookie(DEMO_SESSION_COOKIE, DEMO_SESSION_COOKIE_VALUE, DEMO_COOKIE_MAX_AGE_SECONDS);
}

export function clearDemoCookieHeader(): string {
  return setHostCookie(DEMO_SESSION_COOKIE, "", 0);
}

const DEMO_ACTIVE_ACCOUNT_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

/**
 * Only an id in DEMO_BUSINESSES is honored, so neither the switch route nor the cookie can name a real account.
 */
export function findDemoBusiness(accountId: string | null | undefined): DemoBusiness | null {
  return DEMO_BUSINESSES.find((b) => b.accountId === accountId) ?? null;
}

export function activeDemoBusiness(request: Request): DemoBusiness {
  return (
    findDemoBusiness(readCookie(request, bare(DEMO_ACTIVE_ACCOUNT_COOKIE))) ?? DEMO_BUSINESSES[0]
  );
}

export function setActiveDemoAccountCookieHeader(business: DemoBusiness): string {
  return setHostCookie(
    DEMO_ACTIVE_ACCOUNT_COOKIE,
    business.accountId,
    DEMO_ACTIVE_ACCOUNT_MAX_AGE_SECONDS,
  );
}

/**
 * Shared by the app-shell guard's not-yet-seeded fallback and /demo/exit so they cannot drift.
 */
export function demoFallbackPath(hasSession: boolean): string {
  return hasSession ? "/console" : "/demos";
}

/**
 * Every mutating action in the app-shell tree is a POST, so blocking non-GET/HEAD makes the demo read-only at one
 * choke point.
 */
export function demoBlocksMethod(method: string): boolean {
  const m = method.toUpperCase();
  return m !== "GET" && m !== "HEAD";
}

function demoMembership(business: DemoBusiness, accountName: string | null): Membership {
  return {
    memberId: `${business.accountId}_member`,
    accountId: business.accountId,
    accountName,
    role: "owner",
    theme: null,
  };
}

/**
 * In DEMO_BUSINESSES order, what the demo's account switcher lists. Read-only; empty before the demo is seeded.
 */
export async function resolveDemoMemberships(db: Db): Promise<Membership[]> {
  const rows = await db
    .select({ id: accounts.id, name: accounts.name })
    .from(accounts)
    .where(
      inArray(
        accounts.id,
        DEMO_BUSINESSES.map((b) => b.accountId),
      ),
    );
  const nameById = new Map(rows.map((r) => [r.id, r.name]));
  return DEMO_BUSINESSES.filter((b) => nameById.has(b.accountId)).map((b) =>
    demoMembership(b, nameById.get(b.accountId) ?? null),
  );
}
