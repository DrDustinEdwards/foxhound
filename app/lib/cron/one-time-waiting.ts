import { and, asc, eq, inArray, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import { failedPayments, getDb } from "~/db";
import {
  type DeclineCategory,
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_WAITING,
  RECOVERY_TICK_LIMIT,
} from "~/lib/constants";
import { ONE_TIME_KINDS } from "~/lib/recovery/payment-kind";
import { buildWaitingStartBatch } from "~/lib/webhooks/one-time-caps";

// THE WAITING ONE-TIME PAYMENTS' TURN. A customer is emailed about one one-time payment at a time; another that fails
// meanwhile waits (status waiting, webhooks/one-time-caps.ts). Every way a sequence ends (paid, settled another way,
// stopped, canceled, closed, run out) leaves its row out of active, so instead of a hook on each of those paths the
// recovery tick asks once a run which recipients are free and starts the oldest waiting payment of each. The tick runs
// every five minutes (CRON_SCHEDULE_RECOVERY_TICK), so a turn starts within minutes of the last sequence ending, and
// its first email still waits its hour from then.

/**
 * Starts the oldest waiting one-time payment of each recipient nobody is emailing now, at most RECOVERY_TICK_LIMIT
 * a run. A start the limits refuse (buildWaitingStartBatch) leaves the payment waiting for a later run. Returns how
 * many started.
 */
export async function startWaitingOneTimeSequences(env: Env, now: Date): Promise<number> {
  const db = getDb(env);
  const busy = alias(failedPayments, "busy");
  const rows = await db
    .select({
      id: failedPayments.id,
      accountId: failedPayments.accountId,
      email: failedPayments.customerEmail,
      kind: failedPayments.kind,
      declineCategory: failedPayments.declineCategory,
    })
    .from(failedPayments)
    .where(
      and(
        eq(failedPayments.status, FAILED_PAYMENT_STATUS_WAITING),
        notExists(
          db
            .select({ one: busy.id })
            .from(busy)
            .where(
              and(
                eq(busy.accountId, failedPayments.accountId),
                sql`lower(trim(${busy.customerEmail})) = lower(trim(${failedPayments.customerEmail}))`,
                inArray(busy.kind, ONE_TIME_KINDS),
                eq(busy.status, FAILED_PAYMENT_STATUS_ACTIVE),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(failedPayments.detectedAt), asc(failedPayments.id))
    .limit(RECOVERY_TICK_LIMIT);
  // One per recipient: the oldest. The next waits for the sequence this one starts to end.
  const seen = new Set<string>();
  const turns = rows.filter((r) => {
    const key = `${r.accountId}\u0000${r.email.trim().toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  let started = 0;
  for (const turn of turns) {
    await db.batch(
      buildWaitingStartBatch(db, {
        accountId: turn.accountId,
        failedPaymentId: turn.id,
        email: turn.email,
        kind: turn.kind,
        declineCategory: turn.declineCategory as DeclineCategory,
        now,
      }),
    );
    const [row] = await db
      .select({ status: failedPayments.status })
      .from(failedPayments)
      .where(eq(failedPayments.id, turn.id));
    if (row?.status === FAILED_PAYMENT_STATUS_ACTIVE) started += 1;
  }
  return started;
}
