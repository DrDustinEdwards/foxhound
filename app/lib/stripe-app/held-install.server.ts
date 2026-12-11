// A STRIPE APP INSTALL APPROVED BEFORE ANYONE SIGNED IN. Stripe can send a code with no state to /stripe-app/installed
// (the Dashboard's install shortcut, or any install that did not start on /connect). A code is single-use and valid
// 5 minutes (docs.stripe.com/stripe-apps/api-authentication/oauth), too short to survive a sign-up, so it is exchanged
// at once and its sealed tokens are held here for this browser: the row is found only by the hash of a random secret
// in the browser's HttpOnly cookie. Whoever then signs in or signs up in that browser takes it, and it becomes their
// claim (requestLink), which still attaches nothing until the Stripe app confirms it as that person.

import { readCookie } from "@dustinedwards/site-runtime/headers";
import { sha256Hex } from "@dustinedwards/site-runtime/encoding";
import { and, eq, gt, lte } from "drizzle-orm";

import { getDb, stripeAppHeldInstalls } from "~/db";
import { generateSecret } from "~/lib/auth/mcp-tokens";
import { bare, setHostCookie } from "~/lib/http/cookies";

import type { AppInstall } from "./link.server";

/** As long as a link claim: enough to sign up and come back, short enough that a forgotten one goes. */
const HELD_MAX_AGE_MS = 30 * 60_000;

const HELD_INSTALL_COOKIE = "__Host-fh_held_install";

const secretOf = (request: Request) => readCookie(request, bare(HELD_INSTALL_COOKIE));

export function hasHeldInstall(request: Request): boolean {
  return Boolean(secretOf(request));
}

export function clearHeldInstallCookie(): string {
  return setHostCookie(HELD_INSTALL_COOKIE, "", 0);
}

/** Keep an exchanged install for this browser. Returns the Set-Cookie that names it. */
export async function holdInstall(
  env: Env,
  install: AppInstall,
  stripeToken: string,
  now = Date.now(),
): Promise<string> {
  const secret = generateSecret();
  await deleteStaleHeldInstalls(env, now);
  await getDb(env)
    .insert(stripeAppHeldInstalls)
    .values({
      id: crypto.randomUUID(),
      browserKey: await sha256Hex(secret),
      stripeUserId: install.stripeAccountId,
      livemode: install.livemode,
      stripeToken,
      createdAt: new Date(now),
    });
  return setHostCookie(HELD_INSTALL_COOKIE, secret, HELD_MAX_AGE_MS / 1000);
}

/** This browser's held install, removed as it is read so it is taken once; null when there is none or it is too old. */
export async function takeHeldInstall(
  env: Env,
  request: Request,
  now = Date.now(),
): Promise<{ install: AppInstall; stripeToken: string } | null> {
  const secret = secretOf(request);
  if (!secret) return null;
  const [row] = await getDb(env)
    .delete(stripeAppHeldInstalls)
    .where(
      and(
        eq(stripeAppHeldInstalls.browserKey, await sha256Hex(secret)),
        gt(stripeAppHeldInstalls.createdAt, new Date(now - HELD_MAX_AGE_MS)),
      ),
    )
    .returning();
  if (!row) return null;
  return {
    install: { stripeAccountId: row.stripeUserId, livemode: row.livemode },
    stripeToken: row.stripeToken,
  };
}

/** Delete every held install too old to take, so its sealed tokens do not outlive it. Returns how many went. */
export async function deleteStaleHeldInstalls(env: Env, now = Date.now()): Promise<number> {
  const gone = await getDb(env)
    .delete(stripeAppHeldInstalls)
    .where(lte(stripeAppHeldInstalls.createdAt, new Date(now - HELD_MAX_AGE_MS)))
    .returning({ id: stripeAppHeldInstalls.id });
  return gone.length;
}
