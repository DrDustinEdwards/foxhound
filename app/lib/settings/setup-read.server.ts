import { and, asc, eq, gte, isNotNull, isNull, sql } from "drizzle-orm";

import { type Db, disputes, failedPayments, recoverySteps } from "~/db";
import { listAuditRuns } from "~/lib/audit/persist.server";
import { toStoredAuditRun } from "~/lib/audit/render";
import { runAuditNow } from "~/lib/audit/run-now.server";
import { FAILED_PAYMENT_STATUS_ACTIVE } from "~/lib/constants";
import { stepPendingCondition } from "~/lib/cron/due-steps";
import { openDisputesWhere } from "~/lib/dashboard/console.server";
import { isIpWithinRateLimit } from "~/lib/http/rate-limit";
import { RATE_LIMIT_AUDIT } from "~/lib/http/rate-limit-buckets";
import { groupSumByCurrency } from "~/lib/money/totals";
import { listActiveFailedPayments } from "~/lib/recovery/queries.server";
import { isEmailStep, isRetryStep } from "~/lib/recovery/schedule";
import { readHistory } from "~/lib/webhooks/missed-events.server";
import { errorMessage, logEvent, scrubText } from "@dustinedwards/site-runtime/log";

import type { getPrimarySenderConnection } from "./queries.server";
import { readStartCheck, type StartCheck } from "./start-check.server";

// One part per request so each fits in one: event history, then the audit, then the start check. The page asks
// again until it has the count.

type Connection = NonNullable<Awaited<ReturnType<typeof getPrimarySenderConnection>>>;

export async function auditSinceConnecting(db: Db, accountId: string, connection: Connection) {
  const [run] = await listAuditRuns(db, accountId, 1);
  return run && (connection.connectedAt === null || run.runAt >= connection.connectedAt)
    ? toStoredAuditRun(run)
    : null;
}

export async function nextEvidenceDeadline(db: Db, accountId: string, now: Date) {
  const [next] = await db
    .select({ at: disputes.evidenceDeadline })
    .from(disputes)
    .where(
      and(
        openDisputesWhere(accountId),
        isNotNull(disputes.evidenceDeadline),
        gte(disputes.evidenceDeadline, now),
      ),
    )
    .orderBy(asc(disputes.evidenceDeadline))
    .limit(1);
  return next?.at ?? null;
}

/** A step's soonest run: a backoff's time when it has one, as stepDueCondition reads it. */
const runsAt =
  sql`min(coalesce(${recoverySteps.nextRetryAt}, ${recoverySteps.scheduledAt}))`.mapWith(
    recoverySteps.scheduledAt,
  );

/** A time already past runs within minutes. */
export async function nextRuns(db: Db, accountId: string) {
  const [active, pending] = await Promise.all([
    listActiveFailedPayments(db, accountId),
    db
      .select({ stepType: recoverySteps.stepType, at: runsAt })
      .from(recoverySteps)
      .innerJoin(failedPayments, eq(failedPayments.id, recoverySteps.failedPaymentId))
      .where(
        and(
          eq(recoverySteps.accountId, accountId),
          eq(failedPayments.status, FAILED_PAYMENT_STATUS_ACTIVE),
          isNull(failedPayments.deletedAt),
          stepPendingCondition(),
        ),
      )
      .groupBy(recoverySteps.stepType)
      .orderBy(asc(runsAt)),
  ]);
  const first = (matches: (stepType: string) => boolean) =>
    pending.find((s) => matches(s.stepType))?.at ?? null;
  return {
    count: active.length,
    totals: groupSumByCurrency(active.map((p) => ({ currency: p.currency, cents: p.amountCents }))),
    emailAt: first(isEmailStep),
    retryAt: first(isRetryStep),
  };
}

export type SetupRead = { done: true; check: StartCheck } | { done: false; failed?: string };

const READ_FAILED = "Foxhound could not read your Stripe account.";

export async function readNextPart(
  env: Env,
  db: Db,
  accountId: string,
  connection: Connection,
  request: Request,
): Promise<SetupRead> {
  const now = new Date();
  try {
    if (connection.historyReadAt === null) {
      const read = await readHistory(env, connection.stripeUserId, connection.livemode, now);
      return read === "failed" ? { done: false, failed: READ_FAILED } : { done: false };
    }
    if ((await auditSinceConnecting(db, accountId, connection)) === null) {
      if (!(await isIpWithinRateLimit(env, request, "audit-run", RATE_LIMIT_AUDIT))) {
        return { done: false, failed: "Too many audits in the last hour. Try again later." };
      }
      await runAuditNow(env, db, accountId, now);
      return { done: false };
    }
    return { done: true, check: await readStartCheck(env, db, accountId, now) };
  } catch (err) {
    logEvent(
      "setup_read_failed",
      { accountId, error: scrubText(errorMessage(err)) },
      { level: "error" },
    );
    return { done: false, failed: READ_FAILED };
  }
}
