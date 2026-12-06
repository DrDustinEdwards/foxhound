// LINKING A STRIPE APP INSTALL TO A FOXHOUND ACCOUNT, in two halves. The app's onboarding view asks the backend (a
// signed call) for a link; the link opens /stripe-app/link on foxhoundapp.com, where the person signs in and asks to
// link, which records a claim (requestLink). Nothing is attached yet: the link is a URL, and whoever it was forwarded
// to could open it. The attach happens when the app, back in the Dashboard, confirms the claim with a signed call
// from that Stripe account, after showing whose sign-in asked (confirmLink). A live install joins the person's
// active account, or a new one when they have none. A sandbox install always gets its own new account, billing
// exempt with customer emails off, so test data never sits beside a live merchant's.

import { readSignedToken, signToken } from "@dustinedwards/site-runtime/signed-token";
import { and, eq, gt, isNull } from "drizzle-orm";

import {
  accountMembers,
  accounts,
  getDb,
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
import { MEMBER_ROLE, MEMBER_STATUS } from "~/lib/auth/roles";
import { linkKeys } from "~/lib/http/signed-token";
import { executeMoneyWrite } from "~/lib/money/execute";
import { stripeForConnection } from "~/lib/stripe/connection-client";
import { isLiveAttachmentConflict } from "~/lib/stripe/connections.server";

const LINK_PURPOSE = "stripe-app-link";
/** A link, and the claim it records, are good for 30 minutes: long enough to sign up, short enough that a forwarded
 *  one goes stale. */
const LINK_MAX_AGE_MS = 30 * 60_000;

const LINK_PATH = "/stripe-app/link";

export interface AppInstall {
  stripeAccountId: string;
  livemode: boolean;
}

interface LinkTokenPayload extends AppInstall {
  purpose: typeof LINK_PURPOSE;
  iat: number;
}

/** The address the onboarding view opens, carrying the install it was signed for. */
export async function linkUrl(env: Env, origin: string, install: AppInstall): Promise<string> {
  const payload: LinkTokenPayload = {
    purpose: LINK_PURPOSE,
    ...install,
    iat: Date.now(),
  };
  const token = await signToken(linkKeys(env), payload);
  return `${origin}${LINK_PATH}?t=${encodeURIComponent(token)}`;
}

/** The install a link names, or null when it is forged, for another purpose, or stale. */
export async function readLinkToken(
  env: Env,
  token: string | null,
  now = Date.now(),
): Promise<AppInstall | null> {
  if (!token) return null;
  let parsed: Partial<LinkTokenPayload> | null;
  try {
    parsed = (await readSignedToken(linkKeys(env), token)) as Partial<LinkTokenPayload> | null;
  } catch {
    // No link key is set: no link can be read.
    return null;
  }
  if (!parsed || parsed.purpose !== LINK_PURPOSE) return null;
  if (typeof parsed.stripeAccountId !== "string" || !parsed.stripeAccountId.startsWith("acct_")) {
    return null;
  }
  if (typeof parsed.livemode !== "boolean" || typeof parsed.iat !== "number") return null;
  if (now - parsed.iat > LINK_MAX_AGE_MS || parsed.iat > now + 60_000) return null;
  return { stripeAccountId: parsed.stripeAccountId, livemode: parsed.livemode };
}

/** What the link page offers this person for this install. */
export type LinkPlan =
  | { kind: "linked"; accountId: string }
  | { kind: "held_elsewhere" }
  | { kind: "not_owner"; accountName: string | null }
  | { kind: "join"; accountId: string; accountName: string | null }
  | { kind: "create"; sandbox: boolean };

/** The Stripe account's mode-matched connection, if one is active. */
async function activeConnection(env: Env, install: AppInstall) {
  const [row] = await getDb(env)
    .select({ accountId: stripeConnections.accountId })
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.stripeUserId, install.stripeAccountId),
        eq(stripeConnections.livemode, install.livemode),
        isNull(stripeConnections.disconnectedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function planLink(
  env: Env,
  userId: string,
  activeAccountId: string | null,
  install: AppInstall,
): Promise<LinkPlan> {
  const db = getDb(env);
  const memberships = await listMemberships(db, userId);
  const existing = await activeConnection(env, install);
  if (existing) {
    // Held elsewhere is reported without naming the account, which would leak another merchant's tenancy.
    return memberships.some((m) => m.accountId === existing.accountId)
      ? { kind: "linked", accountId: existing.accountId }
      : { kind: "held_elsewhere" };
  }
  if (!install.livemode) return { kind: "create", sandbox: true };
  const active: Membership | null = resolveActiveMembershipFrom(memberships, activeAccountId);
  if (!active) return { kind: "create", sandbox: false };
  if (active.role !== MEMBER_ROLE.OWNER)
    return { kind: "not_owner", accountName: active.accountName };
  return {
    kind: "join",
    accountId: active.accountId,
    accountName: active.accountName,
  };
}

/** The Stripe account's display name, read in the install's own mode; null when it cannot be read. */
async function stripeAccountName(env: Env, install: AppInstall): Promise<string | null> {
  try {
    const stripe = await stripeForConnection(env, {
      kind: "app",
      stripeUserId: install.stripeAccountId,
      stripeAccessToken: null,
      livemode: install.livemode,
    });
    if (!stripe) return null;
    const account = await stripe.accounts.retrieve(install.stripeAccountId);
    return account.business_profile?.name ?? account.settings?.dashboard?.display_name ?? null;
  } catch {
    return null;
  }
}

export type LinkResult = { ok: true; accountId: string } | { ok: false; plan: LinkPlan };

/** Make the link the plan offers. Planned again here, so a claim made earlier cannot act on a stale plan. */
async function linkInstall(
  env: Env,
  userId: string,
  activeAccountId: string | null,
  install: AppInstall,
  claimId: string,
  now = new Date(),
): Promise<LinkResult> {
  const plan = await planLink(env, userId, activeAccountId, install);
  if (plan.kind === "linked") return { ok: true, accountId: plan.accountId };
  if (plan.kind !== "join" && plan.kind !== "create") return { ok: false, plan };

  const stripeName = await stripeAccountName(env, install);
  const accountId = plan.kind === "join" ? plan.accountId : crypto.randomUUID();
  const connection = {
    id: crypto.randomUUID(),
    accountId,
    stripeUserId: install.stripeAccountId,
    kind: "app" as const,
    livemode: install.livemode,
    name: stripeName,
    isPrimary: true,
    connectedAt: now,
    createdAt: now,
  };
  const name =
    plan.kind === "create" && plan.sandbox
      ? stripeName
        ? `${stripeName} (sandbox)`
        : "Sandbox"
      : stripeName;
  try {
    const { applied } = await executeMoneyWrite(env, {
      accountId,
      // One key per claim, not per person: the key is kept for good on the account's Durable Object, so a key that
      // repeated across claims would turn a join after a disconnect into a replay that attaches nothing.
      idempotencyKey: `stripe-app-link:${install.stripeAccountId}:${install.livemode}:${userId}:${claimId}`,
      build: (tx) =>
        plan.kind === "join"
          ? [tx.insert(stripeConnections).values(connection)]
          : [
              tx.insert(accounts).values({
                id: accountId,
                name: name ?? "Stripe account",
                createdAt: now,
                // A sandbox account bills nothing and mails no one.
                billingExempt: install.livemode ? false : true,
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
    if (isLiveAttachmentConflict(err)) return { ok: false, plan: { kind: "held_elsewhere" } };
    throw err;
  }
  return { ok: true, accountId };
}

/** The person's side: record that they asked to link this install, replacing any earlier claim for it. Returns the
 *  plan, so the page can say what confirming in Stripe will do, or why it cannot. */
export async function requestLink(
  env: Env,
  userId: string,
  activeAccountId: string | null,
  install: AppInstall,
  now = new Date(),
): Promise<LinkPlan> {
  const plan = await planLink(env, userId, activeAccountId, install);
  if (plan.kind !== "join" && plan.kind !== "create") return plan;
  const claim = {
    stripeUserId: install.stripeAccountId,
    livemode: install.livemode,
    userId,
    activeAccountId,
    createdAt: now,
  };
  await getDb(env)
    .insert(stripeAppLinkClaims)
    .values(claim)
    .onConflictDoUpdate({
      target: [stripeAppLinkClaims.stripeUserId, stripeAppLinkClaims.livemode],
      // A new id per request: it is the claim's nonce in the money write's idempotency key.
      set: { id: crypto.randomUUID(), userId, activeAccountId, createdAt: now },
    });
  return plan;
}

const claimFor = (install: AppInstall) =>
  and(
    eq(stripeAppLinkClaims.stripeUserId, install.stripeAccountId),
    eq(stripeAppLinkClaims.livemode, install.livemode),
  );

/** The install's fresh claim, with the email of the sign-in that made it, for the app to show before confirming. */
export async function pendingClaim(env: Env, install: AppInstall, now = Date.now()) {
  const [row] = await getDb(env)
    .select({
      id: stripeAppLinkClaims.id,
      userId: stripeAppLinkClaims.userId,
      activeAccountId: stripeAppLinkClaims.activeAccountId,
      email: user.email,
    })
    .from(stripeAppLinkClaims)
    .innerJoin(user, eq(user.id, stripeAppLinkClaims.userId))
    .where(
      and(claimFor(install), gt(stripeAppLinkClaims.createdAt, new Date(now - LINK_MAX_AGE_MS))),
    )
    .limit(1);
  return row ?? null;
}

/** The app's side, from a verified signed call for this install: attach the fresh claim and clear it. The Stripe user
 *  who confirmed is recorded as the claim's Foxhound sign-in (stripeAppUsers). Null when there is no fresh claim to
 *  confirm. */
export async function confirmLink(
  env: Env,
  install: AppInstall,
  stripeUserId: string,
  now = new Date(),
): Promise<LinkResult | null> {
  const claim = await pendingClaim(env, install, now.getTime());
  if (!claim) return null;
  const result = await linkInstall(
    env,
    claim.userId,
    claim.activeAccountId,
    install,
    claim.id,
    now,
  );
  const db = getDb(env);
  if (result.ok) {
    const caller = {
      accountId: result.accountId,
      stripeUserId,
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
  }
  // The claim goes only once it attached: a refusal leaves it to be retried or to expire.
  if (result.ok) await db.delete(stripeAppLinkClaims).where(claimFor(install));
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
