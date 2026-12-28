// The source a signup is tagged with (signup-source.ts). The emailed link is often opened on another device, which
// holds no cookie, so the browser that asks for it leaves the source under a hash of the address for a day.

import { sha256Hex } from "@dustinedwards/site-runtime/encoding";
import { and, eq, gt, lte } from "drizzle-orm";

import { getDb, signupSourceHolds, type Db } from "~/db";
import { hasHeldInstall } from "~/lib/stripe-app/held-install.server";

import { isSignupSource, viaOf, type SignupSource } from "./signup-source";

const HOLD_MS = 24 * 60 * 60 * 1000;

const emailHash = (email: string) => sha256Hex(email.trim().toLowerCase());

/** What this browser says: a ?via= it followed, else Stripe's side when it holds a Stripe App install. */
function sourceOfBrowser(request: Request): SignupSource | null {
  return viaOf(request) ?? (hasHeldInstall(request) ? "stripe-marketplace" : null);
}

/** Called when /login or /signup is asked to email `email`. */
export async function holdSignupSource(
  env: Env,
  request: Request,
  email: string,
  now = Date.now(),
): Promise<void> {
  const source = sourceOfBrowser(request);
  if (!source) return;
  const db = getDb(env);
  const held = { emailHash: await emailHash(email), source, createdAt: new Date(now) };
  await db.batch([
    db.delete(signupSourceHolds).where(lte(signupSourceHolds.createdAt, new Date(now - HOLD_MS))),
    // The first one stands, as the cookie's does.
    db.insert(signupSourceHolds).values(held).onConflictDoNothing(),
  ]);
}

export async function sourceAtSignup(
  db: Db,
  request: Request,
  email: string,
  now = Date.now(),
): Promise<SignupSource | null> {
  const here = sourceOfBrowser(request);
  if (here) return here;
  const [row] = await db
    .select({ source: signupSourceHolds.source })
    .from(signupSourceHolds)
    .where(
      and(
        eq(signupSourceHolds.emailHash, await emailHash(email)),
        gt(signupSourceHolds.createdAt, new Date(now - HOLD_MS)),
      ),
    );
  return isSignupSource(row?.source) ? row.source : null;
}
