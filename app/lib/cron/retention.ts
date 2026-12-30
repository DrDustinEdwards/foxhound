import { and, inArray, lt, sql, type SQL } from "drizzle-orm";
import { inList } from "@dustinedwards/site-runtime/d1";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";

import type { Db } from "~/db";
import {
  accountEvents,
  adminApiCalls,
  mcpCalls,
  aiCalls,
  aiCallsMonthly,
  changedRows,
  emailSends,
  engagementEvents,
  eventDeliveries,
  getDb,
  healthScoreHistory,
  predictions,
  webhookEvents,
} from "~/db";
import {
  DAY_MS,
  RETENTION_ACCOUNT_EVENTS_DAYS,
  RETENTION_ADMIN_API_CALLS_DAYS,
  RETENTION_AI_CALLS_DAYS,
  RETENTION_EMAIL_SENDS_DAYS,
  RETENTION_ENGAGEMENT_DAYS,
  RETENTION_HEALTH_SCORE_DAYS,
  RETENTION_MCP_CALLS_DAYS,
  RETENTION_PREDICTIONS_DAYS,
  RETENTION_SWEEP_LIMIT,
  RETENTION_SWEEP_MAX_PASSES,
  RETENTION_WEBHOOK_EVENTS_DAYS,
} from "~/lib/constants";
import { monthKey } from "@dustinedwards/site-runtime/time";

import type { CronJobResult } from "./run";

export function cutoffFor(days: number, nowMs: number): Date {
  return new Date(nowMs - days * DAY_MS);
}

/**
 * The delete is by predicate, not a bound id list, so it cannot exceed D1's bound-parameter limit.
 */
async function deleteOlderThan(
  db: Db,
  table: SQLiteTable,
  idColumn: SQLiteColumn,
  tsColumn: SQLiteColumn,
  cutoff: Date,
  /** A further condition, such as nothing still pointing at the row. */
  also?: SQL,
): Promise<number> {
  const predicate = also ? and(lt(tsColumn, cutoff), also) : lt(tsColumn, cutoff);
  let deleted = 0;
  // Pages until a short one, so a table that grows faster than one page a day still drains. Capped to bound the run.
  for (let pass = 0; pass < RETENTION_SWEEP_MAX_PASSES; pass++) {
    const rows = await db
      .select({ id: idColumn })
      .from(table)
      .where(predicate)
      .limit(RETENTION_SWEEP_LIMIT);
    if (rows.length === 0) break;
    await db
      .delete(table)
      .where(
        inArray(
          idColumn,
          db.select({ id: idColumn }).from(table).where(predicate).limit(RETENTION_SWEEP_LIMIT),
        ),
      );
    deleted += rows.length;
    if (rows.length < RETENTION_SWEEP_LIMIT) break;
  }
  return deleted;
}

function sweepOlderThan(
  table: SQLiteTable,
  idColumn: SQLiteColumn,
  tsColumn: SQLiteColumn,
  days: number,
  also?: SQL,
): (env: Env) => Promise<CronJobResult> {
  return async (env) => ({
    rowsProcessed: await deleteOlderThan(
      getDb(env),
      table,
      idColumn,
      tsColumn,
      cutoffFor(days, Date.now()),
      also,
    ),
  });
}

export const sweepEngagementEvents = sweepOlderThan(
  engagementEvents,
  engagementEvents.id,
  engagementEvents.occurredAt,
  RETENTION_ENGAGEMENT_DAYS,
);
// A send can be older than the open or click that points at it, and the foreign key has no ON DELETE, so one such row
// would fail the whole batch every night. A send goes only once nothing points at it.
export const sweepEmailSends = sweepOlderThan(
  emailSends,
  emailSends.id,
  emailSends.createdAt,
  RETENTION_EMAIL_SENDS_DAYS,
  sql`NOT EXISTS (SELECT 1 FROM ${engagementEvents} WHERE ${engagementEvents.emailSendId} = ${emailSends.id})`,
);
export const sweepAdminApiCalls = sweepOlderThan(
  adminApiCalls,
  adminApiCalls.id,
  adminApiCalls.createdAt,
  RETENTION_ADMIN_API_CALLS_DAYS,
);
/** A second inside the cutoff: the table's delete trigger counts its 90 days in whole seconds, and one row it still
 *  holds would abort the night's whole delete. */
export async function sweepMcpCalls(env: Env): Promise<CronJobResult> {
  const cutoff = cutoffFor(RETENTION_MCP_CALLS_DAYS, Date.now() - 1000);
  return {
    rowsProcessed: await deleteOlderThan(
      getDb(env),
      mcpCalls,
      mcpCalls.id,
      mcpCalls.createdAt,
      cutoff,
    ),
  };
}
export const sweepWebhookEvents = sweepOlderThan(
  webhookEvents,
  webhookEvents.id,
  webhookEvents.receivedAt,
  RETENTION_WEBHOOK_EVENTS_DAYS,
);
/** Deliveries first: each points at its event. */
export async function sweepAccountEvents(env: Env): Promise<CronJobResult> {
  const db = getDb(env);
  const old = lt(accountEvents.occurredAt, cutoffFor(RETENTION_ACCOUNT_EVENTS_DAYS, Date.now()));
  await db
    .delete(eventDeliveries)
    .where(
      inArray(
        eventDeliveries.eventId,
        db.select({ id: accountEvents.id }).from(accountEvents).where(old),
      ),
    );
  return { rowsProcessed: changedRows(await db.delete(accountEvents).where(old)) };
}
export const sweepHealthScoreHistory = sweepOlderThan(
  healthScoreHistory,
  healthScoreHistory.id,
  healthScoreHistory.recordedAt,
  RETENTION_HEALTH_SCORE_DAYS,
);
export const sweepPredictions = sweepOlderThan(
  predictions,
  predictions.id,
  predictions.predictedAt,
  RETENTION_PREDICTIONS_DAYS,
);

export interface AiCallRow {
  id: string;
  accountId: string | null;
  model: string;
  promptTokens: number;
  completionTokens: number;
  costCents: number;
  createdAt: Date;
}
export interface AiCallAggregate {
  accountKey: string;
  model: string;
  month: string;
  promptTokens: number;
  completionTokens: number;
  costCents: number;
}

/**
 * By account, model and UTC month. A null account becomes "" so platform-level calls share one bucket.
 */
export function aggregateAiCalls(rows: AiCallRow[]): AiCallAggregate[] {
  const map = new Map<string, AiCallAggregate>();
  for (const r of rows) {
    const accountKey = r.accountId ?? "";
    const month = monthKey(r.createdAt);
    const key = `${accountKey}|${r.model}|${month}`;
    const agg = map.get(key) ?? {
      accountKey,
      model: r.model,
      month,
      promptTokens: 0,
      completionTokens: 0,
      costCents: 0,
    };
    agg.promptTokens += r.promptTokens;
    agg.completionTokens += r.completionTokens;
    agg.costCents += r.costCents;
    map.set(key, agg);
  }
  return [...map.values()];
}

/**
 * Atomic. The month's cost is the sum of what each call was charged, which rounds up per call.
 */
export async function sweepAiCalls(env: Env): Promise<CronJobResult> {
  const db = getDb(env);
  const cutoff = cutoffFor(RETENTION_AI_CALLS_DAYS, Date.now());
  const rows: AiCallRow[] = await db
    .select({
      id: aiCalls.id,
      accountId: aiCalls.accountId,
      model: aiCalls.model,
      promptTokens: aiCalls.promptTokens,
      completionTokens: aiCalls.completionTokens,
      costCents: aiCalls.costCents,
      createdAt: aiCalls.createdAt,
    })
    .from(aiCalls)
    .where(lt(aiCalls.createdAt, cutoff))
    .limit(RETENTION_SWEEP_LIMIT);
  if (rows.length === 0) return { rowsProcessed: 0 };

  const now = new Date();
  const groups = aggregateAiCalls(rows);
  const upserts = groups.map((g) =>
    db
      .insert(aiCallsMonthly)
      .values({
        accountId: g.accountKey,
        model: g.model,
        month: g.month,
        promptTokens: g.promptTokens,
        completionTokens: g.completionTokens,
        costCents: g.costCents,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [aiCallsMonthly.accountId, aiCallsMonthly.model, aiCallsMonthly.month],
        set: {
          promptTokens: sql`${aiCallsMonthly.promptTokens} + excluded.prompt_tokens`,
          completionTokens: sql`${aiCallsMonthly.completionTokens} + excluded.completion_tokens`,
          costCents: sql`${aiCallsMonthly.costCents} + excluded.cost_cents`,
          updatedAt: now,
        },
      }),
  );

  // By id, not predicate: re-evaluating the cutoff could delete rows written after the SELECT, never rolled up.
  const deleteAggregated = db.delete(aiCalls).where(
    inList(
      aiCalls.id,
      rows.map((r) => r.id),
    ),
  );
  await db.batch([deleteAggregated, ...upserts]);
  return {
    rowsProcessed: rows.length,
    message: `${rows.length} calls into ${groups.length} monthly buckets`,
  };
}
