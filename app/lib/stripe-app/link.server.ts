// LINKING A STRIPE APP INSTALL TO A FOXHOUND ACCOUNT. An install the signed-in person started on /connect, in the same
// browser, for the same account, is attached as Stripe sends them back (linkNow): the state proves who asked and for
// what, as in any OAuth grant. Any other arrival could be somebody else's install, so it takes two halves:
// /stripe-app/installed records the signed-in person's claim with the install's tokens (requestLink), and nothing is
// attached until the app confirms it with a call signed for that Stripe account (confirmLink), carrying the one-time
// code only that person can get at /stripe-app/authorize (docs.stripe.com/stripe-apps/pkce-oauth-flow) and its PKCE
// verifier. A live install joins the person's active account, which they must own and which must hold no other live
// Stripe account and not be a test account. A test-mode or sandbox install gets its own billing-exempt account with
// the recovery switch off, so test data never sits beside a live merchant's.

import { safeEqual } from "@dustinedwards/site-runtime/compare";
import { sha256Hex } from "@dustinedwards/site-runtime/encoding";
import { and, desc, eq, exists, gt, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";

import {
  accountMembers,
  accounts,
  getDb,
  session,
  stripeAppLinkClaims,
  stripeAppUsers,
  stripeConnections,
  user,
} from "~/db";
import {
  listMemberships,
  ownerMembership,
  resolveActiveMembershipFrom,
  type Membership,
} from "~/lib/auth/account";
import { isOwner, MEMBER_ROLE, MEMBER_STATUS } from "~/lib/auth/roles";
import { generateSecret } from "~/lib/auth/mcp-tokens";
import { executeMoneyWrite } from "~/lib/money/execute";
import { verifyPkceS256 } from "~/lib/oauth/token.server";
import { openTokens } from "./tokens.server";
import {
  findActiveConnection,
  isLiveAttachmentConflict,
  isTestAccount,
} from "~/lib/stripe/connections.server";
import { resolveConnection } from "~/lib/webhooks/lookups";

/** Long enough to open the app and confirm, or to sign up first; short enough that a forgotten one goes stale. */
export const CLAIM_MAX_AGE_MS = 30 * 60_000;

/** Confirms a claim takes before it is deleted. The code is 256 random bits, so this only bounds a caller who keeps
 *  sending a stale or wrong one. */
export const CLAIM_CODE_MAX_ATTEMPTS = 5;

export interface AppInstall {
  stripeAccountId: string;
  livemode: boolean;
}

/** What confirming this install would do for this person. `create` is a test install's own new account. */
type LinkPlan =
  | { kind: "linked"; accountId: string; connectionId: string }
  | { kind: "held_elsewhere" }
  | { kind: "not_owner"; accountName: string | null }
  | { kind: "test_account" }
  | { kind: "has_stripe" }
  | { kind: "join"; accountId: string; accountName: string | null }
  | { kind: "create" };

/** The test account this person owns that this Stripe account's test install was last attached to, if any: an
 *  uninstall and reinstall comes back to it and its history, rather than to a new empty account each time. */
async function earlierTestAccount(env: Env, install: AppInstall, memberships: Membership[]) {
  const rows = await getDb(env)
    .select({ accountId: stripeConnections.accountId })
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.stripeUserId, install.stripeAccountId),
        eq(stripeConnections.livemode, false),
        isNotNull(stripeConnections.disconnectedAt),
      ),
    )
    .orderBy(desc(stripeConnections.disconnectedAt));
  for (const row of rows) {
    const mine = memberships.find((m) => m.accountId === row.accountId);
    if (isOwner(mine)) return mine;
  }
  return null;
}

/** The connection this account last held for this Stripe account in this mode, now disconnected. A reinstall takes
 *  it up again rather than adding a row: the failed payments, disputes and sequences recorded against it then reach
 *  Stripe through the new install. */
async function earlierConnectionId(env: Env, accountId: string, install: AppInstall) {
  const [row] = await getDb(env)
    .select({ id: stripeConnections.id })
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.accountId, accountId),
        eq(stripeConnections.stripeUserId, install.stripeAccountId),
        eq(stripeConnections.livemode, install.livemode),
        isNotNull(stripeConnections.disconnectedAt),
      ),
    )
    .orderBy(desc(stripeConnections.disconnectedAt))
    .limit(1);
  return row?.id ?? null;
}

/** `memberships` is the person's own list when the caller has already read it. */
export async function planLink(
  env: Env,
  userId: string,
  activeAccountId: string | null,
  install: AppInstall,
  memberships?: Membership[],
): Promise<LinkPlan> {
  memberships ??= await listMemberships(getDb(env), userId);
  const existing = await resolveConnection(env, install.stripeAccountId, install.livemode);
  if (existing) {
    // Held elsewhere is reported without naming the account, which would leak another merchant's tenancy.
    return memberships.some((m) => m.accountId === existing.accountId)
      ? { kind: "linked", ...existing }
      : { kind: "held_elsewhere" };
  }
  if (!install.livemode) {
    const earlier = await earlierTestAccount(env, install, memberships);
    return earlier
      ? { kind: "join", accountId: earlier.accountId, accountName: earlier.accountName }
      : { kind: "create" };
  }
  const active = resolveActiveMembershipFrom(memberships, activeAccountId);
  if (!isOwner(active)) return { kind: "not_owner", accountName: active?.accountName ?? null };
  // A test account is billing exempt, so a live connection on it would never be billed.
  if (await isTestAccount(getDb(env), active.accountId)) return { kind: "test_account" };
  // One live Stripe account to a Foxhound account: another goes on an account of its own (/connect?add=1).
  if (await findActiveConnection(getDb(env), active.accountId)) return { kind: "has_stripe" };
  return {
    kind: "join",
    accountId: active.accountId,
    accountName: active.accountName,
  };
}

type LinkResult = { ok: true; accountId: string } | { ok: false; plan: LinkPlan };

/** Make the link the plan offers. Planned again here, so a claim made earlier cannot act on a stale plan. An install
 *  that is already linked is not `ok`: its plan says which connection holds it. */
async function linkInstall(
  env: Env,
  install: AppInstall,
  claim: {
    id: string;
    userId: string;
    activeAccountId: string | null;
    stripeToken: string;
    sessionId: string | null;
  },
  stripeName: string | null,
  now: Date,
): Promise<LinkResult> {
  const { userId } = claim;
  const plan = await planLink(env, userId, claim.activeAccountId, install);
  if (plan.kind !== "join" && plan.kind !== "create") return { ok: false, plan };

  // A token that will not open still links, and the next token refresh fills the key in.
  const publishableKey = await openTokens(env, claim.stripeToken).then(
    (tokens) => tokens.publishableKey ?? null,
    () => null,
  );
  const accountId = plan.kind === "join" ? plan.accountId : crypto.randomUUID();
  const earlier = plan.kind === "join" ? await earlierConnectionId(env, accountId, install) : null;
  const connection = {
    id: crypto.randomUUID(),
    accountId,
    stripeUserId: install.stripeAccountId,
    kind: "app" as const,
    stripeAccessToken: claim.stripeToken,
    stripePublishableKey: publishableKey,
    livemode: install.livemode,
    name: stripeName,
    isPrimary: true,
    connectedAt: now,
    createdAt: now,
  };
  try {
    const { applied } = await executeMoneyWrite(env, {
      accountId,
      // One key per claim, not per person: the key is kept for good on the account's Durable Object, so a key that
      // repeated across claims would turn a join after a disconnect into a replay that attaches nothing.
      idempotencyKey: `stripe-app-link:${install.stripeAccountId}:${install.livemode}:${userId}:${claim.id}`,
      build: (tx) =>
        earlier
          ? [
              tx
                .update(stripeConnections)
                .set({
                  kind: connection.kind,
                  stripeAccessToken: connection.stripeAccessToken,
                  stripePublishableKey: connection.stripePublishableKey,
                  name: connection.name,
                  connectedAt: now,
                  historyReadAt: null,
                  disconnectedAt: null,
                })
                .where(eq(stripeConnections.id, earlier)),
            ]
          : plan.kind === "join"
            ? [tx.insert(stripeConnections).values(connection)]
            : [
                tx.insert(accounts).values({
                  id: accountId,
                  name: stripeName ? `${stripeName} (test)` : "Test account",
                  createdAt: now,
                  // Only a test install makes an account (planLink), and a test account bills nothing and mails
                  // no one.
                  billingExempt: true,
                  liveSendsEnabled: false,
                }),
                tx.insert(stripeConnections).values(connection),
                tx.insert(accountMembers).values(ownerMembership(accountId, userId, now)),
              ],
    });
    // Not applied means this very claim's write already ran (the key is the claim's): it is attached, not held elsewhere.
    // Another account holding the Stripe account is the unique index's conflict, caught below.
    if (!applied) return { ok: true, accountId };
  } catch (err) {
    // Somebody attached it first. Planned again, it is this person's own ("linked") or held elsewhere.
    if (isLiveAttachmentConflict(err)) {
      return { ok: false, plan: await planLink(env, userId, claim.activeAccountId, install) };
    }
    throw err;
  }
  // The session that asked for this link lands in the account it was made on: a test install's account is new, and
  // every page the person opens from Stripe next is about it. Their other sessions stay where they are.
  if (claim.sessionId) {
    await getDb(env)
      .update(session)
      .set({ activeAccountId: accountId })
      .where(and(eq(session.id, claim.sessionId), eq(session.userId, userId)));
  }
  return { ok: true, accountId };
}

/** Attach an install its own person started on /connect. Any claim waiting on the install goes with it. The Stripe user
 *  is not known here, so approving a dispute inside Stripe is not theirs yet (stripeAppUsers). */
export async function linkNow(
  env: Env,
  install: AppInstall,
  person: {
    userId: string;
    activeAccountId: string | null;
    sessionId: string;
    stripeToken: string;
  },
): Promise<LinkResult> {
  const result = await linkInstall(
    env,
    install,
    { id: crypto.randomUUID(), ...person },
    null,
    new Date(),
  );
  if (result.ok) await getDb(env).delete(stripeAppLinkClaims).where(claimFor(install));
  return result;
}

/** The person's side: record their claim on this install, replacing any earlier one. Returns the plan, so the page
 *  can say what confirming will do, or why it cannot. */
export async function requestLink(
  env: Env,
  userId: string,
  activeAccountId: string | null,
  install: AppInstall,
  stripeToken: string,
  sessionId: string | null = null,
  memberships?: Membership[],
): Promise<LinkPlan> {
  const plan = await planLink(env, userId, activeAccountId, install, memberships);
  if (plan.kind !== "join" && plan.kind !== "create") return plan;
  const claim = {
    stripeUserId: install.stripeAccountId,
    livemode: install.livemode,
    userId,
    activeAccountId,
    sessionId,
    stripeToken,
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
  return plan;
}

const claimFor = (install: AppInstall) =>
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
type WrongCode = { ok: false; wrongCode: true; left: number };

/** Count a confirm against the claim's code, and say whether it was the right one. The count is taken before the
 *  code is compared, in one statement, so confirms sent at once cannot each get a free guess. */
async function tryClaimCode(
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

/** The app's side, from a verified signed call: attach the fresh claim and clear it, when the call carries its code
 *  and verifier. The Stripe user who confirmed is recorded as the claim's sign-in (stripeAppUsers). Null when there is
 *  no fresh claim. */
export async function confirmLink(
  env: Env,
  install: AppInstall,
  confirmer: { stripeUserId: string; accountName: string | null; proof: ClaimProof },
  now = new Date(),
): Promise<LinkResult | WrongCode | null> {
  const claim = await pendingClaim(env, install, now.getTime());
  if (!claim) return null;
  const tried = await tryClaimCode(env, claim, confirmer.proof);
  if (!tried.right) return { ok: false, wrongCode: true, left: tried.left };
  const linked = await linkInstall(env, install, claim, confirmer.accountName, now);
  const result: LinkResult =
    !linked.ok && linked.plan.kind === "linked"
      ? { ok: true, accountId: linked.plan.accountId }
      : linked;
  const db = getDb(env);
  if (result.ok) {
    const caller = {
      accountId: result.accountId,
      stripeUserId: confirmer.stripeUserId,
      stripeAccountId: install.stripeAccountId,
      livemode: install.livemode,
      userId: claim.userId,
    };
    await db
      .insert(stripeAppUsers)
      .values({ id: crypto.randomUUID(), ...caller, createdAt: now })
      .onConflictDoUpdate({
        target: [
          stripeAppUsers.stripeUserId,
          stripeAppUsers.stripeAccountId,
          stripeAppUsers.livemode,
        ],
        set: { accountId: caller.accountId, userId: caller.userId, createdAt: now },
      });
    // The claim goes only once it attached: a refusal leaves it to be retried or to expire.
    await db.delete(stripeAppLinkClaims).where(claimFor(install));
  }
  return result;
}

/** The Foxhound sign-in a signed Stripe caller confirmed a link as, with its email, when it still owns the linked
 *  account; null otherwise, so a sign-in that lost ownership loses what only an owner may do. */
export async function owningCaller(
  env: Env,
  accountId: string,
  caller: AppInstall & { stripeUserId: string },
): Promise<{ userId: string; email: string } | null> {
  const [row] = await getDb(env)
    .select({ userId: user.id, email: user.email })
    .from(stripeAppUsers)
    .innerJoin(user, eq(user.id, stripeAppUsers.userId))
    .innerJoin(
      accountMembers,
      and(
        eq(accountMembers.accountId, stripeAppUsers.accountId),
        eq(accountMembers.userId, stripeAppUsers.userId),
        eq(accountMembers.role, MEMBER_ROLE.OWNER),
        eq(accountMembers.status, MEMBER_STATUS.ACTIVE),
      ),
    )
    .where(
      and(
        eq(stripeAppUsers.accountId, accountId),
        eq(stripeAppUsers.stripeUserId, caller.stripeUserId),
        eq(stripeAppUsers.stripeAccountId, caller.stripeAccountId),
        eq(stripeAppUsers.livemode, caller.livemode),
      ),
    )
    .limit(1);
  return row ?? null;
}
