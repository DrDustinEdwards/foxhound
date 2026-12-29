import { and, desc, eq, isNull, sql } from "drizzle-orm";

import { expiringCardAlerts, type Db } from "~/db";
import { emailPanel } from "~/lib/stripe-app/objects.server";

/** What a helpdesk or Zapier shows about one customer, by email: their failed payments and disputes, newest first, and
 *  a card about to expire. `path`s become whole addresses. */
export async function customerByEmail(db: Db, accountId: string, origin: string, email: string) {
  const [{ recoveries, disputes }, [card]] = await Promise.all([
    emailPanel(db, accountId, email),
    db
      .select({
        brand: expiringCardAlerts.cardBrand,
        last4: expiringCardAlerts.cardLast4,
        month: expiringCardAlerts.expiresMonth,
        year: expiringCardAlerts.expiresYear,
      })
      .from(expiringCardAlerts)
      .where(
        and(
          eq(expiringCardAlerts.accountId, accountId),
          isNull(expiringCardAlerts.deletedAt),
          eq(expiringCardAlerts.reason, "card_expiring"),
          eq(sql`lower(${expiringCardAlerts.customerEmail})`, email.trim().toLowerCase()),
        ),
      )
      .orderBy(desc(expiringCardAlerts.createdAt))
      .limit(1),
  ]);
  return {
    payments: recoveries.map(({ path, ...payment }) => ({ ...payment, url: `${origin}${path}` })),
    disputes: disputes.map(({ path, ...dispute }) => ({ ...dispute, url: `${origin}${path}` })),
    expiringCard: card ?? null,
  };
}

export type CustomerCard = Awaited<ReturnType<typeof customerByEmail>>;
