import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import { inList } from "@dustinedwards/site-runtime/d1";
import { byAccountActive } from "~/db/scope";
import {
  type Db,
  expiringCardAlerts,
  failedPayments,
  recoveredPayments,
  recoverySteps,
  winBackSequences,
} from "~/db";
import type { DeclineCategory } from "~/lib/constants";
import { latestCleanClick } from "./attribution";
import { tookEffectResult } from "./dashboard-queries.server";
import type { ExpiringCardAlertRow, RecoveryStepRow, WinBackSequenceRow } from "./queries.server";

// Recovery read models, account-scoped and read-only.

export async function listStepsForFailedPayments(
  db: Db,
  accountId: string,
  failedPaymentIds: string[],
): Promise<RecoveryStepRow[]> {
  if (failedPaymentIds.length === 0) return [];
  return db
    .select()
    .from(recoverySteps)
    .where(
      and(
        eq(recoverySteps.accountId, accountId),
        isNull(recoverySteps.deletedAt),
        inList(recoverySteps.failedPaymentId, failedPaymentIds),
      ),
    );
}

export async function countStepsForFailedPayments(
  db: Db,
  accountId: string,
  failedPaymentIds: string[],
): Promise<Map<string, { executed: number; total: number }>> {
  const counts = new Map<string, { executed: number; total: number }>();
  if (failedPaymentIds.length === 0) return counts;
  const rows = await db
    .select({
      failedPaymentId: recoverySteps.failedPaymentId,
      executed: count(recoverySteps.executedAt),
      total: count(),
    })
    .from(recoverySteps)
    .where(
      and(
        byAccountActive(recoverySteps.accountId, recoverySteps.deletedAt, accountId),
        inList(recoverySteps.failedPaymentId, failedPaymentIds),
      ),
    )
    .groupBy(recoverySteps.failedPaymentId);
  for (const row of rows)
    counts.set(row.failedPaymentId, { executed: row.executed, total: row.total });
  return counts;
}

export interface ExecutedRecoveryStepRow {
  id: string;
  stepType: string;
  executedAt: Date;
  result: string | null;
  openedAt: Date | null;
  /** Null when suspect: like attribution, the rates count human clicks only. */
  clickedAt: Date | null;
  aiSubject: string | null;
  aiBodyHtml: string | null;
  declineCategory: DeclineCategory;
  creditedRecovery: boolean;
}

/** Every step that ran and took effect, for /recovery/sequence. */
export async function listExecutedRecoverySteps(
  db: Db,
  accountId: string,
): Promise<ExecutedRecoveryStepRow[]> {
  const rows = await db
    .select({
      id: recoverySteps.id,
      stepType: recoverySteps.stepType,
      executedAt: recoverySteps.executedAt,
      result: recoverySteps.result,
      openedAt: recoverySteps.openedAt,
      clickedAt: recoverySteps.clickedAt,
      clickSuspectReason: recoverySteps.clickSuspectReason,
      lastCleanClickAt: recoverySteps.lastCleanClickAt,
      aiSubject: recoverySteps.aiSubject,
      // One body per card: the newest step's with a subject. Every other body stays in the database.
      aiBodyHtml: sql<string | null>`case when row_number() over (
        partition by ${failedPayments.declineCategory}, ${recoverySteps.stepType}
        order by ${recoverySteps.aiSubject} is null, ${recoverySteps.executedAt} desc
      ) = 1 then ${recoverySteps.aiBodyHtml} end`,
      declineCategory: failedPayments.declineCategory,
      creditedRecoveryId: recoveredPayments.id,
    })
    .from(recoverySteps)
    .innerJoin(failedPayments, eq(failedPayments.id, recoverySteps.failedPaymentId))
    .leftJoin(recoveredPayments, eq(recoveredPayments.recoveredByStepId, recoverySteps.id))
    .where(
      and(
        eq(recoverySteps.accountId, accountId),
        eq(failedPayments.isRenewalNoise, false),
        sql`${recoverySteps.executedAt} is not null`,
        tookEffectResult(),
      ),
    );
  return rows.map((r) => ({
    id: r.id,
    stepType: r.stepType,
    executedAt: r.executedAt as Date,
    result: r.result,
    openedAt: r.openedAt,
    clickedAt: latestCleanClick(r),
    aiSubject: r.aiSubject,
    aiBodyHtml: r.aiBodyHtml,
    declineCategory: r.declineCategory as DeclineCategory,
    creditedRecovery: r.creditedRecoveryId !== null,
  }));
}

interface RowWindow {
  limit: number;
  offset: number;
}

export function countWinbackSequences(db: Db, accountId: string): Promise<number> {
  return db.$count(winBackSequences, eq(winBackSequences.accountId, accountId));
}

/** Newest first; every row unless a window is given. */
export async function listWinbackSequences(
  db: Db,
  accountId: string,
  window?: RowWindow,
): Promise<WinBackSequenceRow[]> {
  const rows = db
    .select()
    .from(winBackSequences)
    .where(eq(winBackSequences.accountId, accountId))
    .orderBy(desc(winBackSequences.createdAt), winBackSequences.id);
  return window ? rows.limit(window.limit).offset(window.offset) : rows;
}

/** Cards only unless `includeNoPaymentMethod`: a 'no_payment_method' row's month and year are a trial end, not a
 *  card expiry. */
const activeAlerts = (accountId: string) =>
  byAccountActive(expiringCardAlerts.accountId, expiringCardAlerts.deletedAt, accountId);

export function countExpiringCardAlerts(db: Db, accountId: string): Promise<number> {
  return db.$count(expiringCardAlerts, activeAlerts(accountId));
}

/** Soonest first; every row unless a window is given. */
export async function listExpiringCardAlerts(
  db: Db,
  accountId: string,
  options: { includeNoPaymentMethod?: boolean; window?: RowWindow } = {},
): Promise<ExpiringCardAlertRow[]> {
  const active = activeAlerts(accountId);
  const rows = db
    .select()
    .from(expiringCardAlerts)
    .where(
      options.includeNoPaymentMethod
        ? active
        : and(active, eq(expiringCardAlerts.reason, "card_expiring")),
    )
    .orderBy(
      expiringCardAlerts.expiresYear,
      expiringCardAlerts.expiresMonth,
      expiringCardAlerts.id,
    );
  const { window } = options;
  return window ? rows.limit(window.limit).offset(window.offset) : rows;
}
