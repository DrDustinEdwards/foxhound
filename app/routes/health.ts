import {
  authRateLimiterOf,
  cronLockOf,
  cronTickerOf,
  moneyWriterOf,
  rateLimiterOf,
} from "~/lib/bindings.server";
import { auditLogCheck } from "@dustinedwards/site-runtime/audit-log";
import {
  aiOutcomeCheck,
  authSpikeCheck,
  durableObjectCheck,
  emailCheck,
  imagesCheck,
  queueCheck,
  r2Check,
  siteHealthResponse,
} from "@dustinedwards/site-runtime/health";
import { d1FireStore } from "@dustinedwards/site-runtime/routine";

import { cronConfig, getDb } from "~/db";
import { d1BackupStatus } from "~/lib/backup/d1-backup";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { isCronEnabled } from "~/lib/cron/gating";
import { cronEveryMinutes } from "~/lib/cron/run";

import type { Route } from "./+types/health";

// Unauthenticated health through site-runtime's siteHealthResponse. No ids, no merchant data.
// FAIL LEVEL IS D1 ALONE: without it the site is down and 503 is true. Every other check warns. No check wakes a Durable Object, lists R2 or mails anyone (the route is public, so it must cost nothing). The Renderer is left out: the deploy's live gate covers it.
export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  return siteHealthResponse(env, {
    backup: () => d1BackupStatus(env),
    jobs: () => enabledCronJobs(env),
    checks: [
      r2Check("media", env.MEDIA),
      r2Check("evidence", env.EVIDENCE),
      r2Check("audit-bucket", env.AUDIT_BUCKET),
      imagesCheck("images", env.IMAGES),
      emailCheck("email", env.EMAIL),
      queueCheck("audit-queue", env.AUDIT_QUEUE),
      durableObjectCheck("money-writer", moneyWriterOf(env)),
      durableObjectCheck("cron-lock", cronLockOf(env)),
      durableObjectCheck("cron-ticker", cronTickerOf(env)),
      durableObjectCheck("rate-limiter", rateLimiterOf(env)),
      durableObjectCheck("auth-rate-limiter", authRateLimiterOf(env)),
      authSpikeCheck(env.DB),
      // The last real winback email call failed; no model is run here.
      aiOutcomeCheck("winback-email", d1FireStore(env.DB, "ai_outcomes")),
      // The merchant MCP's tool-call log.
      auditLogCheck(env),
    ].map((check) => ({ ...check, level: "warn" as const })),
  });
}

/** A job cron_config disables is left out, and one with a longer minimum interval is judged by it. The registry is imported here to keep its billing and recovery graph out of other requests. */
async function enabledCronJobs(env: Env) {
  const [{ CRON_JOBS }, config] = await Promise.all([
    import("~/lib/cron/registry"),
    getDb(env).select().from(cronConfig),
  ]);
  const byName = new Map(config.map((row) => [row.cronName, row]));
  return CRON_JOBS.filter((job) => isCronEnabled(byName.get(job.name) ?? null)).map((job) => ({
    name: job.name,
    everyMinutes: Math.max(
      cronEveryMinutes(job.schedule),
      byName.get(job.name)?.minIntervalMinutes ?? 0,
    ),
  }));
}
