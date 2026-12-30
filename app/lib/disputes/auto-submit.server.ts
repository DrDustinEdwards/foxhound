import { and, eq, gt, isNotNull, isNull, not, notInArray } from "drizzle-orm";

import { accounts, disputes, type Db } from "~/db";
import { beganWhileOverdue } from "~/lib/billing/overdue";
import { HOUR_MS } from "~/lib/constants";
import { accountProcessingEligibleCondition } from "~/lib/cron/due-steps";

import { DISPUTE_AUTO_SUBMIT_HOURS, SUBMITTED_OR_RESOLVED } from "./approval";

/** What auto-submit takes, whenever its deadline is: `disputes` joined to its account. */
export const autoSubmits = (now: Date) =>
  and(
    notInArray(disputes.state, [...SUBMITTED_OR_RESOLVED]),
    isNull(disputes.submittedAt),
    eq(disputes.status, "needs_response"),
    gt(disputes.evidenceDeadline, now),
    isNotNull(disputes.stripeConnectionId),
    eq(accounts.disputeAutoSubmit, true),
    isNotNull(accounts.disputeAutoSubmitAt),
    isNotNull(accounts.disputeAutoSubmitByEmail),
    eq(accounts.disputesEnabled, true),
    accountProcessingEligibleCondition(),
    not(beganWhileOverdue(disputes.accountId, disputes.createdAt)),
  );

/** When auto-submit will send this dispute's response, or null when it will not. */
export async function readAutoSubmitDueAt(
  db: Db,
  accountId: string,
  disputeId: string,
  now: Date,
): Promise<Date | null> {
  const [row] = await db
    .select({ deadline: disputes.evidenceDeadline })
    .from(disputes)
    .innerJoin(accounts, eq(accounts.id, disputes.accountId))
    .where(and(eq(disputes.accountId, accountId), eq(disputes.id, disputeId), autoSubmits(now)));
  return row?.deadline
    ? new Date(row.deadline.getTime() - DISPUTE_AUTO_SUBMIT_HOURS * HOUR_MS)
    : null;
}
