// A STRIPE APP INSTALL APPROVED BEFORE ANYONE SIGNED IN. Stripe can send a code with no state to /stripe-app/installed
// (the Dashboard's install shortcut, or any install that did not start on /connect). A code is single-use and valid
// 5 minutes (docs.stripe.com/stripe-apps/api-authentication/oauth), too short to survive a sign-up, so it is exchanged
// at once and its sealed tokens are held here for this browser: the row is found only by the hash of a random secret
// in the browser's HttpOnly cookie. Anyone can plant a code in a browser with a link, so a held install is never
// taken on arrival: the person signed in there must see which Stripe account it is and press Link on
// /stripe-app/installed (a same-origin POST) before it becomes their claim (requestLink), and the claim still
// attaches nothing until the Stripe app confirms it as that person.

import { cookiePairs } from "@dustinedwards/site-runtime/headers";
import { sha256Hex } from "@dustinedwards/site-runtime/encoding";
import { eq, lte } from "drizzle-orm";

import { getDb, stripeAppHeldInstalls } from "~/db";
import { generateSecret } from "~/lib/auth/mcp-tokens";
import { setHostCookie } from "~/lib/http/cookies";

import type { AppInstall } from "./link.server";

/** As long as a link claim: enough to sign up and come back, short enough that a forgotten one goes. */
const HELD_MAX_AGE_MS = 30 * 60_000;

const HELD_INSTALL_COOKIE = "__Host-fh_held_install";

/** The secret, from the __Host- cookie only: a __Secure- one could have been set by a sibling subdomain or a
 *  plaintext page, which site-runtime's readCookie would also accept. */
const secretOf = (request: Request) =>
  cookiePairs(request).find(([name]) => name === HELD_INSTALL_COOKIE)?.[1] || null;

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

type HeldInstall = { install: AppInstall; stripeToken: string };

const fresh = (row: { createdAt: Date }, now: number) =>
  row.createdAt.getTime() > now - HELD_MAX_AGE_MS;

const heldOf = (row: { stripeUserId: string; livemode: boolean; stripeToken: string }) => ({
  install: { stripeAccountId: row.stripeUserId, livemode: row.livemode },
  stripeToken: row.stripeToken,
});

/** This browser's held install; null when there is none or it is too old. `take` removes it as it is read, too old
 *  or not, so it is taken once. Left in place, a too-old one is deleted as it is found. */
async function heldHere(
  env: Env,
  request: Request,
  take: boolean,
  now: number,
): Promise<HeldInstall | null> {
  const secret = secretOf(request);
  if (!secret) return null;
  const where = eq(stripeAppHeldInstalls.browserKey, await sha256Hex(secret));
  const db = getDb(env);
  const [row] = take
    ? await db.delete(stripeAppHeldInstalls).where(where).returning()
    : await db.select().from(stripeAppHeldInstalls).where(where).limit(1);
  if (row && fresh(row, now)) return heldOf(row);
  if (row && !take) await db.delete(stripeAppHeldInstalls).where(where);
  return null;
}

/** This browser's held install, left in place, for the page that asks whether to link it. */
export const peekHeldInstall = (env: Env, request: Request, now = Date.now()) =>
  heldHere(env, request, false, now);

/** This browser's held install, removed as it is read so it is taken once. */
export const takeHeldInstall = (env: Env, request: Request, now = Date.now()) =>
  heldHere(env, request, true, now);

/** Delete every held install too old to take, so its sealed tokens do not outlive it. Returns how many went. */
export async function deleteStaleHeldInstalls(env: Env, now = Date.now()): Promise<number> {
  const gone = await getDb(env)
    .delete(stripeAppHeldInstalls)
    .where(lte(stripeAppHeldInstalls.createdAt, new Date(now - HELD_MAX_AGE_MS)))
    .returning({ id: stripeAppHeldInstalls.id });
  return gone.length;
}
