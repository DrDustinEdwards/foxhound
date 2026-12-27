import { exportAuditLog } from "@dustinedwards/site-runtime/audit-log";
import { pruneNotFound } from "@dustinedwards/site-runtime/not-found";

import { getDb } from "~/db";
import { sweepClosedDisputeFiles } from "~/lib/disputes/evidence-retention.server";
import { describeMonthlyAuditRun, enqueueMonthlyAudits } from "~/lib/audit/monthly.server";
import {
  creditOwedFeeLines,
  creditSweepFailureError,
  describeCreditSweep,
} from "~/lib/billing/credit-note";
import { computeBillingPeriod, describeSweepRun, runMonthlyBilling } from "~/lib/billing/run";
import {
  CRON_SCHEDULE_MINUTE,
  CRON_SCHEDULE_DAILY,
  CRON_SCHEDULE_EXPIRING_CARDS,
  CRON_SCHEDULE_WEEKLY,
  CRON_SCHEDULE_MONTHLY,
  CRON_SCHEDULE_MONTHLY_AUDIT,
  CRON_SCHEDULE_RECOVERY_TICK,
  RECOVERY_TICK_CRON_NAME,
  RETENTION_PAGE_404_DAILY_DAYS,
} from "~/lib/constants";
import { runBlogMaintenance } from "~/lib/carrel/handler.server";
import { DEMO_BUSINESSES, DEMO_RESET_CRON_NAME } from "~/lib/demo/constants";
import { seedDemoAccount } from "~/lib/demo/seed";
import { runIntelligenceAiForAllAccounts } from "~/lib/intelligence/ai-run.server";
import { runAlertsForAllAccounts } from "~/lib/intelligence/alert-run.server";
import { runIntelligenceSyncForAllAccounts } from "~/lib/intelligence/sync.server";
import { upgradeMissedRetryAttributions } from "~/lib/recovery/record-recovery";

import { pruneAuthEvents, pruneExpiredAuth } from "@dustinedwards/site-runtime/sign-in";

import { runD1Backup, runEvidenceBackup, runMediaFilesBackup } from "~/lib/backup/d1-backup";
import {
  deauthorizeRetryFailureError,
  describeDeauthorizeRetry,
  retryFailedDeauthorizations,
} from "~/lib/stripe/deauthorize-retry.server";
import { checkSenderDomains } from "~/lib/settings/sender-domain.server";
import { deleteStaleHeldInstalls } from "~/lib/stripe-app/held-install.server";
import { deleteStaleClaims } from "~/lib/stripe-app/claims.server";
import {
  describeDisputeReminderRun,
  DISPUTE_REMINDERS_CRON_NAME,
  runDisputeReminders,
} from "~/lib/cron/dispute-reminders";
import { describeDisputeAutoSubmitRun, runDisputeAutoSubmit } from "~/lib/cron/dispute-auto-submit";
import { runSetupNotices, SETUP_NOTICES_CRON_NAME } from "~/lib/cron/setup-notices";
import { describeExpiringCardRun, runExpiringCards } from "~/lib/cron/expiring-cards";
import {
  describeDisputeFeePricing,
  disputeFeePricingFailureError,
  priceUnpricedDisputeFees,
} from "~/lib/disputes/fee-pricing.server";
import { describeWeeklyDigestRun, runWeeklyDigest } from "~/lib/cron/digest";
import { sweepDeletedCustomerEvents } from "~/lib/webhooks/deleted-customer-events";
import {
  describeMissedEventSweep,
  sweepMissedStripeEvents,
} from "~/lib/webhooks/missed-events.server";
import { describeWinbackRun, runWinbackSends } from "~/lib/cron/winback";
import { runCodePageDates } from "~/lib/page-dates.server";
import { alertCronFailure, billingFailureError, runCronHealthCheck } from "./alerts.server";
import { runRecoveryTick } from "./recovery-tick";
import { cronSteps, type CronHandler } from "./run";
import {
  sweepAdminApiCalls,
  sweepAiCalls,
  sweepEmailSends,
  sweepEngagementEvents,
  sweepHealthScoreHistory,
  sweepPredictions,
  sweepWebhookEvents,
} from "./retention";

// The scheduled-job registry: every cron schedule's handlers, dispatched by scheduled() in workers/app.ts through runScheduledJobs.

export interface CronJob {
  name: string;
  schedule: string;
  handler: CronHandler;
}

/**
 * Alert on a job's partial failure while its run still records ok: the run did
 * its work, but something in it needs a person.
 */
async function alertOnFailure(
  env: Env,
  cronName: string,
  ctx: Parameters<CronHandler>[1],
  error: string | null,
  now: Date,
): Promise<void> {
  if (!error) return;
  await alertCronFailure(env, getDb(env), { cronName, runId: ctx?.runId ?? null, error }, now);
}

/** The monthly billing run; its message carries the charge-retry sweep's status. */
const billingMonthly: CronHandler = async (env, ctx) => {
  const nowMs = Date.now();
  const { accounts, sweep } = await runMonthlyBilling(env, nowMs);
  await alertOnFailure(
    env,
    "billing-monthly",
    ctx,
    billingFailureError(
      accounts.filter((r) => r.error !== undefined).map((r) => r.accountId),
      computeBillingPeriod(nowMs).periodStart,
    ),
    new Date(nowMs),
  );
  const applied = accounts.flatMap((r) => r.invoices).filter((i) => i.applied);
  return {
    rowsProcessed: applied.length,
    message: `${accounts.length} accounts, ${applied.length} invoices, ${describeSweepRun(sweep)}`,
  };
};

/**
 * A per-account failure must fail the run: runScheduledJobs records the run failed and alerts
 * (alertCronFailure) only when the handler throws, after the loop gave every account its turn.
 */
function failOnAccountErrors(results: readonly { accountId: string; error: string | null }[]) {
  const failed = results.filter((r) => r.error !== null);
  if (failed.length === 0) return;
  throw new Error(
    `${failed.length} of ${results.length} accounts failed (${failed.map((r) => r.accountId).join(", ")}): ${failed[0].error}`,
  );
}

const intelligenceSync: CronHandler = async (env) => {
  const results = await runIntelligenceSyncForAllAccounts(env, Date.now());
  failOnAccountErrors(results);
  const customersProcessed = results.reduce((sum, r) => sum + r.customersProcessed, 0);
  const snapshotsWritten = results.filter((r) => r.snapshotWritten).length;
  const truncatedAccounts = results.filter((r) => r.truncated).length;
  const truncatedNote =
    truncatedAccounts > 0
      ? `, ${truncatedAccounts} TRUNCATED (raise INTELLIGENCE_MAX_CUSTOMERS_SCANNED)`
      : "";
  return {
    rowsProcessed: customersProcessed,
    message: `${results.length} accounts, ${snapshotsWritten} snapshots, ${customersProcessed} customers${truncatedNote}`,
  };
};

const recoveryTick: CronHandler = (env, ctx) => runRecoveryTick(env, {}, ctx?.runId ?? null);

const alertsEvaluate: CronHandler = async (env) => {
  const { accounts, fired } = await runAlertsForAllAccounts(env, Date.now());
  return { rowsProcessed: fired, message: `${accounts} accounts, ${fired} alerts fired` };
};

const intelligenceAi: CronHandler = async (env) => {
  const results = await runIntelligenceAiForAllAccounts(env, Date.now());
  failOnAccountErrors(results);
  const customersScored = results.reduce((sum, r) => sum + r.customersScored, 0);
  return {
    rowsProcessed: customersScored,
    message: `${results.length} accounts, ${customersScored} customers scored`,
  };
};

const siteApiMaintenance: CronHandler = async (env) => {
  const run = await runBlogMaintenance(env);
  return {
    rowsProcessed: run.retried + run.emptied,
    message: `${run.retried} hooks retried, ${run.emptied} trashed posts deleted`,
  };
};

/** Rebuilds the seeded demo businesses daily; no Stripe or AI call, and the demo accounts are firewalled out of every other cron (DEMO_ACCOUNT_ID_PREFIX). */
const demoReset: CronHandler = async (env) => {
  await seedDemoAccount(getDb(env), new Date());
  return {
    rowsProcessed: DEMO_BUSINESSES.length,
    message: `${DEMO_BUSINESSES.length} demo accounts reseeded`,
  };
};

const weeklyDigest: CronHandler = async (env) => {
  const result = await runWeeklyDigest(env, new Date());
  return { rowsProcessed: result.sent, message: describeWeeklyDigestRun(result) };
};

const winbackSend: CronHandler = async (env) => {
  const result = await runWinbackSends(env, new Date());
  return { rowsProcessed: result.sent, message: describeWinbackRun(result) };
};

const disputeReminders: CronHandler = async (env, ctx) => {
  const now = new Date();
  const result = await runDisputeReminders(env, now, ctx?.runId ?? null);
  const auto = await runDisputeAutoSubmit(env, now, ctx?.runId ?? null);
  return {
    rowsProcessed: result.sent + auto.submitted,
    message: `${describeDisputeReminderRun(result)}; ${describeDisputeAutoSubmitRun(auto)}`,
  };
};

const setupNotices: CronHandler = async (env, ctx) => {
  const { sent, failed } = await runSetupNotices(env, new Date(), ctx?.runId ?? null);
  return { rowsProcessed: sent, message: `${sent} sent, ${failed} failed` };
};

const expiringCards: CronHandler = async (env) => {
  const result = await runExpiringCards(env, new Date());
  return { rowsProcessed: result.send.sent, message: describeExpiringCardRun(result) };
};

/** The nightly D1 dump into R2, then the media and dispute evidence copies beside it. */
const backup = cronSteps([
  { name: "d1", handler: (env) => runD1Backup(env, new Date()) },
  { name: "media", handler: (env) => runMediaFilesBackup(env) },
  { name: "evidence", handler: (env) => runEvidenceBackup(env) },
]);

const retentionPage404: CronHandler = async (env) => {
  await pruneNotFound(env.DB, { days: RETENTION_PAGE_404_DAILY_DAYS });
  return { rowsProcessed: 0, message: `kept the last ${RETENTION_PAGE_404_DAILY_DAYS} days` };
};

/**
 * The credit-note retry. A fee still owed after the sweep alerts, as
 * billing-monthly's per-account failures do.
 *
 * It also runs the retry-attribution sweep first
 * (upgradeMissedRetryAttributions): a recovery the webhook recorded as
 * stripe_baseline after the retry's short reconcile window had closed is
 * upgraded to foxhound_retry, daily and before the 04:00 billing run on the
 * 1st, so the ledger's attribution is right before anything reads it for
 * billing.
 */
const creditNoteRetry: CronHandler = async (env, ctx) => {
  const now = new Date();
  const attribution = await upgradeMissedRetryAttributions(env, now);
  const result = await creditOwedFeeLines(env, now);
  const failures = [
    creditSweepFailureError(result),
    attribution.failed.length > 0
      ? `${attribution.failed.length} retry attribution upgrade(s) failed: ${attribution.failed.map((f) => `${f.failedPaymentId}: ${f.error}`).join("; ")}`
      : null,
  ].filter((f): f is string => f !== null);
  await alertOnFailure(env, "credit-note-retry", ctx, failures.join(" | ") || null, now);
  return {
    rowsProcessed: result.credited + attribution.upgraded,
    message: `${describeCreditSweep(result)}; ${attribution.upgraded} retry attribution(s) upgraded`,
  };
};

/** Prices won disputes whose cap could not be converted at resolution (billing skips them until priced), tells the merchant, and alerts while any stays unpriced. */
const disputeFeePricing: CronHandler = async (env, ctx) => {
  const now = new Date();
  const result = await priceUnpricedDisputeFees(env, now, ctx?.runId ?? null);
  await alertOnFailure(env, "dispute-fee-pricing", ctx, disputeFeePricingFailureError(result), now);
  return { rowsProcessed: result.priced, message: describeDisputeFeePricing(result) };
};

/** Retries the Stripe grant revokes queued on connection rows when one failed, and alerts while any grant is still in place. */
const stripeDeauthorizeRetry: CronHandler = async (env, ctx) => {
  const result = await retryFailedDeauthorizations(env, getDb(env));
  await alertOnFailure(
    env,
    "stripe-deauthorize-retry",
    ctx,
    deauthorizeRetryFailureError(result),
    new Date(),
  );
  return {
    rowsProcessed: result.revoked + result.superseded,
    message: describeDeauthorizeRetry(result),
  };
};

const stripeMissedEvents: CronHandler = async (env) => {
  const result = await sweepMissedStripeEvents(env, new Date());
  return { rowsProcessed: result.replayed, message: describeMissedEventSweep(result) };
};

/**
 * site-runtime's auth_events: rows with no user go after 30 days, the rest
 * after a year. The package owns the table and its rule, so this is its
 * pruneAuthEvents, not a sweep in retention.ts.
 */
const retentionAuthEvents: CronHandler = async (env) => {
  await pruneAuthEvents(env.DB);
  await pruneExpiredAuth(env.DB);
  return {
    rowsProcessed: 0,
    message: "auth_events, expired sessions and verification rows pruned",
  };
};

/**
 * The merchant MCP's tool-call log (TOOL_CALL_LOG): new rows copied to
 * AUDIT_BUCKET, copied rows older than 90 days pruned. A failed write throws,
 * so the run is recorded failed and alerts; /health's tool-call-log check
 * warns once rows go uncopied for two days.
 */
const toolCallLogExport: CronHandler = async (env) => {
  if (!env.AUDIT_BUCKET)
    throw new Error("AUDIT_BUCKET is not bound; the tool-call log is not copied");
  const done = await exportAuditLog(env, env.AUDIT_BUCKET);
  return {
    rowsProcessed: done.exported,
    message: `${done.objects.length} object(s) written, ${done.pruned} row(s) pruned`,
  };
};

/** Evidence files of disputes closed past the window: the objects, then their rows (evidence-retention.server.ts). */
const retentionDisputeFiles: CronHandler = async (env) => ({
  rowsProcessed: await sweepClosedDisputeFiles(getDb(env), env.EVIDENCE, new Date()),
});

/** Stripe App link claims and held installs past their 30 minutes, each holding an install's sealed tokens
 *  (link.server.ts, held-install.server.ts). */
const retentionStripeAppClaims: CronHandler = async (env) => ({
  rowsProcessed: (await deleteStaleClaims(env)) + (await deleteStaleHeldInstalls(env)),
});

const retention = cronSteps([
  { name: "engagement-events", handler: sweepEngagementEvents },
  { name: "email-sends", handler: sweepEmailSends },
  { name: "webhook-events", handler: sweepWebhookEvents },
  { name: "deleted-customer-events", handler: sweepDeletedCustomerEvents },
  { name: "health-score", handler: sweepHealthScoreHistory },
  { name: "predictions", handler: sweepPredictions },
  { name: "page-404", handler: retentionPage404 },
  { name: "ai-calls", handler: sweepAiCalls },
  { name: "admin-api-calls", handler: sweepAdminApiCalls },
  { name: "auth-events", handler: retentionAuthEvents },
  { name: "dispute-files", handler: retentionDisputeFiles },
  { name: "tool-call-log", handler: toolCallLogExport },
  { name: "stripe-app-claims", handler: retentionStripeAppClaims },
]);

/** Merchants' own sending domains, checked with Amazon SES: a lost one moves its mail to Foxhound's address. */
const senderDomains: CronHandler = async (env) => {
  const { checked, changed, failed } = await checkSenderDomains(env, new Date());
  if (failed.length > 0) {
    throw new Error(`${failed.length} of ${checked} sender domains not checked: ${failed[0]}`);
  }
  return { rowsProcessed: checked, message: `${checked} domains checked, ${changed} changed` };
};

/** Sync first: the AI run reads the snapshot it writes. */
const intelligence = cronSteps([
  { name: "sync", handler: intelligenceSync },
  { name: "ai", handler: intelligenceAi },
]);

const stripeCatchUp = cronSteps([
  { name: "credit-notes", handler: creditNoteRetry },
  { name: "deauthorize", handler: stripeDeauthorizeRetry },
  { name: "missed-events", handler: stripeMissedEvents },
]);

const cronHealth: CronHandler = async (env) =>
  runCronHealthCheck(env, getDb(env), CRON_JOBS, new Date());

const monthlyAudit: CronHandler = async (env, ctx) => {
  const result = await enqueueMonthlyAudits(env, new Date(), ctx?.runId ?? null);
  return { rowsProcessed: result.optedIn, message: describeMonthlyAuditRun(result) };
};

export const CRON_JOBS: CronJob[] = [
  { name: RECOVERY_TICK_CRON_NAME, schedule: CRON_SCHEDULE_RECOVERY_TICK, handler: recoveryTick },
  { name: "winback-send", schedule: CRON_SCHEDULE_RECOVERY_TICK, handler: winbackSend },
  {
    name: DISPUTE_REMINDERS_CRON_NAME,
    schedule: CRON_SCHEDULE_RECOVERY_TICK,
    handler: disputeReminders,
  },
  { name: SETUP_NOTICES_CRON_NAME, schedule: CRON_SCHEDULE_RECOVERY_TICK, handler: setupNotices },
  { name: "alerts-evaluate", schedule: CRON_SCHEDULE_RECOVERY_TICK, handler: alertsEvaluate },
  { name: "weekly-digest", schedule: CRON_SCHEDULE_WEEKLY, handler: weeklyDigest },
  { name: "site-api-maintenance", schedule: CRON_SCHEDULE_MINUTE, handler: siteApiMaintenance },
  { name: "cron-health", schedule: CRON_SCHEDULE_DAILY, handler: cronHealth },
  { name: "expiring-cards", schedule: CRON_SCHEDULE_EXPIRING_CARDS, handler: expiringCards },
  { name: "backup", schedule: CRON_SCHEDULE_DAILY, handler: backup },
  { name: DEMO_RESET_CRON_NAME, schedule: CRON_SCHEDULE_DAILY, handler: demoReset },
  { name: "stripe-catch-up", schedule: CRON_SCHEDULE_DAILY, handler: stripeCatchUp },
  { name: "sender-domains", schedule: CRON_SCHEDULE_DAILY, handler: senderDomains },
  { name: "dispute-fee-pricing", schedule: CRON_SCHEDULE_DAILY, handler: disputeFeePricing },
  { name: "billing-monthly", schedule: CRON_SCHEDULE_MONTHLY, handler: billingMonthly },
  { name: "intelligence", schedule: CRON_SCHEDULE_DAILY, handler: intelligence },
  { name: "monthly-audit", schedule: CRON_SCHEDULE_MONTHLY_AUDIT, handler: monthlyAudit },
  { name: "retention", schedule: CRON_SCHEDULE_DAILY, handler: retention },
  // The day each code-written sitemap page last changed, for /sitemap.xml's
  // lastmod.
  { name: "page-dates", schedule: CRON_SCHEDULE_DAILY, handler: runCodePageDates },
];

/** The jobs registered for a given cron schedule string. */
export function jobsForSchedule(cron: string): CronJob[] {
  return CRON_JOBS.filter((j) => j.schedule === cron);
}

/**
 * The jobs Capsid Admin may run now (the operator API's run_job,
 * app/lib/operator.server.ts). An allowlist, so a job added later is not
 * runnable now until someone decides it is safe: none of these moves money,
 * submits a dispute, sends a merchant or customer email or spends AI budget.
 */
const RUN_NOW: Record<string, { backup?: boolean }> = {
  backup: { backup: true },
  retention: {},
  "cron-health": {},
  "site-api-maintenance": {},
  "page-dates": {},
  // Stripe reads and its own tables only; no model call (narrative.ts is a template).
  intelligence: {},
};

export const RUN_NOW_JOBS: (CronJob & { backup?: boolean })[] = CRON_JOBS.filter((j) =>
  Object.hasOwn(RUN_NOW, j.name),
).map((j) => ({ ...j, ...RUN_NOW[j.name] }));
