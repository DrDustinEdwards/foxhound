import { getDb } from "~/db";
import { SETUP_PATH } from "~/lib/nav/paths";
import { getAccount, readRecoverySwitch } from "~/lib/settings/queries.server";
import { findActiveConnection } from "~/lib/stripe/connections.server";

import { resolveActiveMembership } from "./account";
import { DEFAULT_NEXT_PATH } from "./next-path";
import type { getSession } from "./session";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;

/**
 * Where a signed-in person lands when nothing named a destination: /connect
 * while their active account has no live Stripe connection (or no account yet,
 * which /connect names first), /setup while its recovery has never been on,
 * else /console. An explicit next= (an invite, the
 * OAuth authorize page) is kept as given.
 */
export async function signedInLanding(env: Env, session: Session, next: string): Promise<string> {
  if (next !== DEFAULT_NEXT_PATH) return next;
  const db = getDb(env);
  const membership = await resolveActiveMembership(
    db,
    session.user.id,
    session.session.activeAccountId ?? null,
  );
  if (!membership) return "/connect";
  const [connection, recovery] = await Promise.all([
    findActiveConnection(db, membership.accountId),
    readRecoverySwitch(db, membership.accountId),
  ]);
  if (!connection) return "/connect";
  return recovery.neverOn ? SETUP_PATH : next;
}

/** Whether the signed-in person's active account has recovery on, had it on once, or never has. */
export async function recoveryState(env: Env, session: Session): Promise<"on" | "off" | "never"> {
  const db = getDb(env);
  const membership = await resolveActiveMembership(
    db,
    session.user.id,
    session.session.activeAccountId ?? null,
  );
  const account = membership && (await getAccount(db, membership.accountId));
  if (account?.liveSendsEnabled) return "on";
  return account?.recoveryStartedAt ? "off" : "never";
}
