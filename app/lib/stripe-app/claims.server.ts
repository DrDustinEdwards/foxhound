// THE CLAIM ON A STRIPE APP INSTALL: one signed-in person's waiting request, which the app in Stripe confirms with the
// one-time code only that person can get at /stripe-app/authorize and its PKCE verifier. link.server.ts says what a
// confirmed claim does.

import { safeEqual } from "@dustinedwards/site-runtime/compare";
import { sha256Hex } from "@dustinedwards/site-runtime/encoding";
import { and, eq, exists, gt, isNull, lt, lte, or, sql } from "drizzle-orm";

import { getDb, session, stripeAppLinkClaims, user } from "~/db";
import { generateSecret } from "~/lib/auth/mcp-tokens";
import { verifyPkceS256 } from "~/lib/oauth/token.server";

/** Long enough to open the app and confirm, or to sign up first; short enough that a forgotten one goes stale. */
export const CLAIM_MAX_AGE_MS = 30 * 60_000;

/** Confirms a claim takes before it is deleted. The code is 256 random bits, so this only bounds a caller who keeps
 *  sending a stale or wrong one. */
export const CLAIM_CODE_MAX_ATTEMPTS = 5;

export interface AppInstall {
  stripeAccountId: string;
  livemode: boolean;
}

/** Write the install's one claim over any earlier one. */
export async function putClaim(
  env: Env,
  install: AppInstall,
  asker: {
    userId: string;
    activeAccountId: string | null;
    sessionId: string | null;
    stripeToken: string;
  },
) {
  const claim = {
    stripeUserId: install.stripeAccountId,
    livemode: install.livemode,
    ...asker,
    code: null,
    codeChallenge: null,
    codeAttempts: 0,
    createdAt: new Date(),
  };
  // Other installs' expired claims go now, not at the nightly sweep.
  await deleteStaleClaims(env);
  await getDb(env)
    .insert(stripeAppLinkClaims)
    .values(claim)
    .onConflictDoUpdate({
      target: [stripeAppLinkClaims.stripeUserId, stripeAppLinkClaims.livemode],
      // A new id per request: it is the claim's nonce in the money write's idempotency key.
      set: { ...claim, id: crypto.randomUUID() },
    });
}

export const claimFor = (install: AppInstall) =>
  and(
    eq(stripeAppLinkClaims.stripeUserId, install.stripeAccountId),
    eq(stripeAppLinkClaims.livemode, install.livemode),
  );

/** Delete every claim too old to confirm, so its sealed tokens do not outlive it. Returns how many went. */
export async function deleteStaleClaims(env: Env, now = Date.now()): Promise<number> {
  const gone = await getDb(env)
    .delete(stripeAppLinkClaims)
    .where(lte(stripeAppLinkClaims.createdAt, new Date(now - CLAIM_MAX_AGE_MS)))
    .returning({ id: stripeAppLinkClaims.id });
  return gone.length;
}

/** The install's fresh claim, with the email of the sign-in that made it, for the app to show before confirming. A
 *  claim whose session has ended (signed out, or expired) is no claim: the person who asked is no longer there. */
export async function pendingClaim(env: Env, install: AppInstall, now = Date.now()) {
  const db = getDb(env);
  const [row] = await db
    .select({
      id: stripeAppLinkClaims.id,
      userId: stripeAppLinkClaims.userId,
      activeAccountId: stripeAppLinkClaims.activeAccountId,
      sessionId: stripeAppLinkClaims.sessionId,
      stripeToken: stripeAppLinkClaims.stripeToken,
      code: stripeAppLinkClaims.code,
      codeChallenge: stripeAppLinkClaims.codeChallenge,
      email: user.email,
    })
    .from(stripeAppLinkClaims)
    .innerJoin(user, eq(user.id, stripeAppLinkClaims.userId))
    .where(
      and(
        claimFor(install),
        gt(stripeAppLinkClaims.createdAt, new Date(now - CLAIM_MAX_AGE_MS)),
        or(
          isNull(stripeAppLinkClaims.sessionId),
          exists(
            db
              .select({ id: session.id })
              .from(session)
              .where(
                and(
                  eq(session.id, stripeAppLinkClaims.sessionId),
                  eq(session.userId, stripeAppLinkClaims.userId),
                  gt(session.expiresAt, new Date(now)),
                ),
              ),
          ),
        ),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** A one-time code for this person's own fresh claim, bound to the app's PKCE challenge, or null when they have none.
 *  Only its hash is kept; a new approval replaces the code and its count of tries. */
export async function issueClaimCode(
  env: Env,
  install: AppInstall,
  userId: string,
  codeChallenge: string,
): Promise<string | null> {
  const claim = await pendingClaim(env, install);
  if (claim?.userId !== userId) return null;
  const code = generateSecret();
  await getDb(env)
    .update(stripeAppLinkClaims)
    .set({ code: await sha256Hex(code), codeChallenge, codeAttempts: 0 })
    .where(eq(stripeAppLinkClaims.id, claim.id));
  return code;
}

/** Whether the confirm carries the claim's code and the verifier behind its challenge. */
async function proves(
  claim: { code: string | null; codeChallenge: string | null },
  proof: ClaimProof,
): Promise<boolean> {
  if (!claim.code || !claim.codeChallenge || !proof.code) return false;
  const codeMatches = await safeEqual(await sha256Hex(proof.code), claim.code);
  return codeMatches && (await verifyPkceS256(proof.verifier, claim.codeChallenge));
}

/** What the app sends to confirm: the code /stripe-app/authorize gave and the PKCE verifier behind its challenge. */
export interface ClaimProof {
  code: string;
  verifier: string;
}

/** A confirm with the wrong code: `left` is how many more this claim takes, and at none the claim is gone. */
export type WrongCode = { ok: false; wrongCode: true; left: number };

/** Count a confirm against the claim's code, and say whether it was the right one. The count is taken before the
 *  code is compared, in one statement, so confirms sent at once cannot each get a free guess. */
export async function tryClaimCode(
  env: Env,
  claim: { id: string; code: string | null; codeChallenge: string | null },
  proof: ClaimProof,
): Promise<{ right: true } | { right: false; left: number }> {
  const db = getDb(env);
  const [counted] = await db
    .update(stripeAppLinkClaims)
    .set({ codeAttempts: sql`${stripeAppLinkClaims.codeAttempts} + 1` })
    .where(
      and(
        eq(stripeAppLinkClaims.id, claim.id),
        lt(stripeAppLinkClaims.codeAttempts, CLAIM_CODE_MAX_ATTEMPTS),
      ),
    )
    .returning({ attempts: stripeAppLinkClaims.codeAttempts });
  if (counted && (await proves(claim, proof))) return { right: true };
  const left = counted ? CLAIM_CODE_MAX_ATTEMPTS - counted.attempts : 0;
  // Out of tries: the claim and its sealed tokens go, and the person starts again from foxhoundapp.com.
  if (left <= 0) await db.delete(stripeAppLinkClaims).where(eq(stripeAppLinkClaims.id, claim.id));
  return { right: false, left };
}
