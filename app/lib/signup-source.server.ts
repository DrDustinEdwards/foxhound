// The source a signup is tagged with (signup-source.ts). The emailed link is often opened on another device, which
// holds no cookie, so the browser that asks for it leaves the source under a hash of the address. A hold counts for
// a day, goes when its signup reads it, and the nightly sweep deletes the rest. Attribution never blocks a sign-in.

import { sha256Hex } from "@dustinedwards/site-runtime/encoding";
import { logEvent } from "@dustinedwards/site-runtime/log";
import { eq, lte } from "drizzle-orm";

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
  try {
    const held = { emailHash: await emailHash(email), source, createdAt: new Date(now) };
    // The latest ask wins: it is the one whose email is about to be opened.
    await getDb(env)
      .insert(signupSourceHolds)
      .values(held)
      .onConflictDoUpdate({
        target: signupSourceHolds.emailHash,
        set: { source, createdAt: held.createdAt },
      });
  } catch (error) {
    logEvent("signup_source_hold_failed", { error }, { level: "warn" });
  }
}

export async function sourceAtSignup(
  db: Db,
  request: Request,
  email: string,
  now = Date.now(),
): Promise<SignupSource | null> {
  const here = sourceOfBrowser(request);
  try {
    const [row] = await db
      .delete(signupSourceHolds)
      .where(eq(signupSourceHolds.emailHash, await emailHash(email)))
      .returning();
    if (here) return here;
    const fresh = row && row.createdAt.getTime() > now - HOLD_MS;
    return fresh && isSignupSource(row.source) ? row.source : null;
  } catch (error) {
    logEvent("signup_source_read_failed", { error }, { level: "warn" });
    return here;
  }
}

/** The nightly retention step: holds nobody signed up with. */
export async function deleteStaleSignupSourceHolds(db: Db, now = Date.now()): Promise<number> {
  const gone = await db
    .delete(signupSourceHolds)
    .where(lte(signupSourceHolds.createdAt, new Date(now - HOLD_MS)))
    .returning({ emailHash: signupSourceHolds.emailHash });
  return gone.length;
}
