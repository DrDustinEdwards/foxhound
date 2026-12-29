// /admin/operations data layer: the recovery queue's depth, cron-lock health,
// D1 size and per-table growth, env sanity and migration status.

import { cronLockOf } from "~/lib/bindings.server";
import { and, count, eq, isNotNull, isNull, min } from "drizzle-orm";

// drizzle-kit writes this on every `generate`, so it cannot fall behind the
// migrations it records. Bundled at build time; the Worker has no filesystem.
import migrationJournal from "../../../drizzle/migrations/meta/_journal.json";

import type { Db } from "~/db";
import { countRows } from "~/db/scope";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { countActiveRecoveries } from "~/lib/admin/overview.server";
import type { CronLockState, SettingKind } from "~/lib/admin/operations";
import { accountProcessingEligibleCondition, stepDueCondition } from "~/lib/cron/due-steps";
import {
  CRON_LOCK_PEEK_TIMEOUT_MS,
  RETENTION_ADMIN_API_CALLS_DAYS,
  RETENTION_AI_CALLS_DAYS,
  RETENTION_CRON_LOG_DAYS,
  RETENTION_EMAIL_SENDS_DAYS,
  RETENTION_ENGAGEMENT_DAYS,
  RETENTION_HEALTH_SCORE_DAYS,
  RETENTION_PREDICTIONS_DAYS,
  RETENTION_PAGE_404_DAILY_DAYS,
  RETENTION_WEBHOOK_EVENTS_DAYS,
} from "~/lib/constants";
import { CRON_JOBS } from "~/lib/cron/registry";
import { lockHealth } from "@dustinedwards/site-runtime/cron-lock";
import { withTimeout } from "@dustinedwards/site-runtime/time";
import {
  accounts,
  adminApiCalls,
  aiCalls,
  cronRunLog,
  emailSends,
  engagementEvents,
  failedPayments,
  healthScoreHistory,
  predictions,
  page404Daily,
  recoverySteps,
  webhookEvents,
} from "~/db";

/**
 * The live database size: D1 reports it on every query's metadata
 * (`meta.size_after`). D1 refuses `pragma_page_count()` (SQLITE_AUTH), so this
 * is the only in-Worker source.
 */
export async function getD1SizeBytes(env: Env): Promise<number> {
  const result = await env.DB.prepare("SELECT 1").run();
  return result.meta.size_after;
}

/** The build's migration filenames, in order, from drizzle's journal so the list cannot fall behind. */
export const KNOWN_MIGRATIONS: readonly string[] = [...migrationJournal.entries]
  .sort((a, b) => a.idx - b.idx)
  .map((entry) => `${entry.tag}.sql`);

export interface MigrationStatusRow {
  name: string;
  applied: boolean;
  appliedAt: Date | null;
}

/**
 * Which known migrations are applied (with their time), and which applied
 * names this build does not know (a database ahead of the deployed code).
 */
export function diffMigrations(
  known: readonly string[],
  appliedByName: Map<string, string>,
): { rows: MigrationStatusRow[]; unexpectedApplied: string[] } {
  const rows: MigrationStatusRow[] = known.map((name) => {
    const appliedAt = appliedByName.get(name);
    return {
      name,
      applied: appliedAt !== undefined,
      appliedAt: appliedAt ? new Date(appliedAt) : null,
    };
  });
  const knownSet = new Set(known);
  const unexpectedApplied = [...appliedByName.keys()].filter((name) => !knownSet.has(name));
  return { rows, unexpectedApplied };
}

/**
 * Wrangler's own `d1_migrations` table against KNOWN_MIGRATIONS, so a migration
 * that shipped in code but never ran here is flagged rather than absent.
 */
export async function getMigrationStatus(env: Env): Promise<{
  rows: MigrationStatusRow[];
  unexpectedApplied: string[];
}> {
  const result = await env.DB.prepare(
    "SELECT name, applied_at FROM d1_migrations ORDER BY id",
  ).all<{
    name: string;
    applied_at: string;
  }>();
  const appliedByName = new Map(result.results.map((r) => [r.name, r.applied_at]));
  return diffMigrations(KNOWN_MIGRATIONS, appliedByName);
}

export interface GrowthTableRow {
  label: string;
  retentionPolicy: string;
  rowCount: number;
}

/** Row counts for every table a retention rule governs (D1 reports no per-table bytes). */
export async function getGrowthTableCounts(db: Db): Promise<GrowthTableRow[]> {
  const tables: Array<[string, string, SQLiteTable]> = [
    ["Engagement events", `${RETENTION_ENGAGEMENT_DAYS} days, then deleted`, engagementEvents],
    ["Email sends", `${RETENTION_EMAIL_SENDS_DAYS} days`, emailSends],
    ["Webhook events", `${RETENTION_WEBHOOK_EVENTS_DAYS} days`, webhookEvents],
    [
      "Health score history",
      `${RETENTION_HEALTH_SCORE_DAYS} days, then deleted`,
      healthScoreHistory,
    ],
    ["Churn predictions", `${RETENTION_PREDICTIONS_DAYS} days`, predictions],
    ["Cron run log", `${RETENTION_CRON_LOG_DAYS} days, newest 1,500 per job`, cronRunLog],
    ["Page 404s (daily aggregate)", `${RETENTION_PAGE_404_DAILY_DAYS} days`, page404Daily],
    ["Admin API calls", `${RETENTION_ADMIN_API_CALLS_DAYS} days`, adminApiCalls],
    ["AI calls", `${RETENTION_AI_CALLS_DAYS} days raw, monthly cost aggregates after`, aiCalls],
  ];
  return Promise.all(
    tables.map(async ([label, retentionPolicy, table]) => ({
      label,
      retentionPolicy,
      rowCount: await countRows(db, table),
    })),
  );
}

export interface EnvSanityRow {
  name: string;
  kind: SettingKind;
  set: boolean;
  /** Set but wrong, in words that never quote the value. */
  problem: string | null;
}

/**
 * STRIPE_SECRET_KEY must be a live key: Foxhound runs one production Worker,
 * claims and ignores every test-mode webhook and refuses a test-mode Connect
 * token, so a test key here connects nobody and recovers nothing. Only the
 * key's mode prefix is read, never the rest of it.
 */
function stripeKeyProblem(key: unknown): string | null {
  if (typeof key !== "string" || !key) return null;
  return key.startsWith("sk_live_") || key.startsWith("rk_live_") ? null : "Not a live key";
}

/**
 * Every binding, var and secret this Worker uses, by name only: no value is
 * shown, and the one value read is the Stripe key's mode prefix. A hand-kept
 * list, since a Worker cannot list its secrets; test/env-sanity-bindings.test.ts
 * holds its bindings to cloudflare.config.ts.
 */
export function getEnvSanity(env: Env): EnvSanityRow[] {
  const rows: Array<[string, SettingKind]> = [
    ["DB", "binding"],
    ["MONEY_WRITER", "binding"],
    ["CRON_LOCK", "binding"],
    // The five-minute ticker (app/lib/cron/ticker.ts). Unset means recovery,
    // win-back and dispute reminders run only when the */5 trigger fires.
    ["CRON_TICKER", "binding"],
    ["RATE_LIMITER", "binding"],
    ["AUTH_RATE_LIMITER", "binding"],
    // The CSP report sink's limit (site-runtime ./worker). Unset means every
    // report is dropped, still 204.
    ["CSP_REPORT_RATE_LIMIT", "binding"],
    ["TOOL_CALL_LOG", "binding"],
    // The nightly D1 dump bucket. Unset means the backup cron throws on every run and
    // /health reports no backup.
    ["BACKUPS", "binding"],
    // The monthly audit queue producer. Unset means the monthly-audit cron
    // fails on its first send and no account is audited.
    ["AUDIT_QUEUE", "binding"],
    // Merchant dispute evidence files. Unset means uploads answer 503
    // uploads_unavailable and a submission goes to Stripe without files.
    ["EVIDENCE", "binding"],
    // The blog's media library (Carrel uploads, /media/*). Unset means every
    // media call and every /media file fails.
    ["MEDIA", "binding"],
    // The merchant MCP's tool-call log copies. Unset means the daily
    // retention run fails and /health warns after two days.
    ["AUDIT_BUCKET", "binding"],
    // Cloudflare Images: the blog pictures' sizes and Carrel's turns and
    // shrinks. Unset means /media serves originals only.
    ["IMAGES", "binding"],
    ["BETTER_AUTH_URL", "var"],
    ["TURNSTILE_SITE_KEY", "var"],
    ["BETTER_AUTH_SECRET", "secret"],
    ["ADMIN_EMAIL", "secret"],
    ["CO_OWNER_EMAILS", "secret"],
    ["ENCRYPTION_KEY", "secret"],
    ["STRIPE_SECRET_KEY", "secret"],
    ["STRIPE_CLIENT_ID", "secret"],
    ["STRIPE_WEBHOOK_SECRET", "secret"],
    ["STRIPE_PLATFORM_WEBHOOK_SECRET", "secret"],
    ["ANTHROPIC_API_KEY", "secret"],
    ["GOOGLE_CLIENT_ID", "secret"],
    ["GOOGLE_CLIENT_SECRET", "secret"],
    ["TURNSTILE_SECRET_KEY", "secret"],
    // Unset, Settings, Integrations does not offer that tool.
    ["SLACK_CLIENT_ID", "secret"],
    ["SLACK_CLIENT_SECRET", "secret"],
    ["SLACK_SIGNING_SECRET", "secret"],
    ["INTERCOM_CLIENT_ID", "secret"],
    ["INTERCOM_CLIENT_SECRET", "secret"],
    ["SENTRY_DSN", "secret"],
    // Read back by /admin/platform/errors: optional, unset means the page says
    // it cannot read Sentry and names what is missing.
    ["SENTRY_AUTH_TOKEN", "secret"],
    ["SENTRY_ORG", "secret"],
    ["EMAIL", "binding"],
    // The deployed version's time, for /health's cron check.
    ["CF_VERSION_METADATA", "binding"],
  ];
  const values = env as unknown as Record<string, unknown>;
  return rows.map(([name, kind]) => ({
    name,
    kind,
    set: Boolean(values[name]),
    problem: name === "STRIPE_SECRET_KEY" ? stripeKeyProblem(values[name]) : null,
  }));
}

export interface RecoveryQueueDepth {
  activePayments: number;
  /**
   * Steps the recovery tick would run if it ran now: due, on an active payment,
   * on an account it may process (not paused, canceled or demo).
   */
  dueSteps: number;
  /** When the longest-waiting of those steps fell due; null when none waits. */
  oldestDueAt: Date | null;
}

/**
 * The recovery queue's depth, by the tick's own conditions (stepDueCondition
 * and accountProcessingEligibleCondition), so this page and the tick never
 * disagree about what is waiting. A step's due time is its next_retry_at when a
 * send backoff set one, else its scheduled_at; the two are read apart and the
 * earlier taken, so no SQL expression is written by hand.
 */
export async function getRecoveryQueueDepth(
  db: Db,
  now: number = Date.now(),
): Promise<RecoveryQueueDepth> {
  const at = new Date(now);
  const due = and(
    stepDueCondition(at),
    eq(failedPayments.status, "active"),
    accountProcessingEligibleCondition(),
  );
  // The tick's own joins: a step, its payment and its account.
  const onPayment = eq(failedPayments.id, recoverySteps.failedPaymentId);
  const onAccount = eq(accounts.id, recoverySteps.accountId);

  const [activePayments, counted, retried, scheduled] = await Promise.all([
    countActiveRecoveries(db),
    db
      .select({ n: count() })
      .from(recoverySteps)
      .innerJoin(failedPayments, onPayment)
      .innerJoin(accounts, onAccount)
      .where(due),
    db
      .select({ at: min(recoverySteps.nextRetryAt) })
      .from(recoverySteps)
      .innerJoin(failedPayments, onPayment)
      .innerJoin(accounts, onAccount)
      .where(and(due, isNotNull(recoverySteps.nextRetryAt))),
    db
      .select({ at: min(recoverySteps.scheduledAt) })
      .from(recoverySteps)
      .innerJoin(failedPayments, onPayment)
      .innerJoin(accounts, onAccount)
      .where(and(due, isNull(recoverySteps.nextRetryAt))),
  ]);

  const times = [retried[0]?.at, scheduled[0]?.at]
    .filter((t): t is Date => t instanceof Date)
    .map((t) => t.getTime());
  return {
    activePayments,
    dueSteps: counted[0]?.n ?? 0,
    oldestDueAt: times.length > 0 ? new Date(Math.min(...times)) : null,
  };
}

export interface CronLockRow {
  name: string;
  /** unreadable: the lock's Durable Object did not answer; the others are lockHealth's. */
  state: CronLockState;
  heldUntil: Date | null;
}

export async function readCronLocks(env: Env, now: number = Date.now()): Promise<CronLockRow[]> {
  const ns = cronLockOf(env);
  const reads = await Promise.allSettled(
    CRON_JOBS.map((job) =>
      withTimeout(ns.get(ns.idFromName(job.name)).peek(), CRON_LOCK_PEEK_TIMEOUT_MS),
    ),
  );
  return CRON_JOBS.map((job, i) => {
    const read = reads[i];
    if (read.status === "rejected") return { name: job.name, state: "unreadable", heldUntil: null };
    const health = lockHealth(read.value, now);
    return {
      name: job.name,
      state: health.state,
      heldUntil: health.heldUntil === null ? null : new Date(health.heldUntil),
    };
  });
}
