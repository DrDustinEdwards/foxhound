import { and, eq, isNull } from "drizzle-orm";
import { inList } from "@dustinedwards/site-runtime/d1";

import type { Db } from "~/db";
import { stripeConnections } from "~/db";
import type { Membership } from "~/lib/auth/account";

// The account switcher's rows, read only where the header renders, so no stripe_connections join lands on every
// authenticated request for a value only the header reads.

export interface SwitcherAccount {
  id: string;
  name: string | null;
  /**
   * The PRIMARY connection's Stripe account id, or null when the account has no primary connection.
   */
  stripeUserId: string | null;
}

/** One row per membership the caller holds; no memberships reads nothing (the anonymous marketing loader). */
export async function listSwitcherAccounts(
  db: Db,
  memberships: Membership[],
): Promise<SwitcherAccount[]> {
  if (memberships.length === 0) return [];

  const accountIds = memberships.map((m) => m.accountId);
  const connections = await db
    .select({
      accountId: stripeConnections.accountId,
      stripeUserId: stripeConnections.stripeUserId,
    })
    .from(stripeConnections)
    .where(
      and(
        inList(stripeConnections.accountId, accountIds),
        eq(stripeConnections.isPrimary, true),
        isNull(stripeConnections.disconnectedAt),
      ),
    );

  const byAccountId = new Map(connections.map((c) => [c.accountId, c.stripeUserId]));

  return memberships.map((m) => ({
    id: m.accountId,
    name: m.accountName,
    stripeUserId: byAccountId.get(m.accountId) ?? null,
  }));
}
