// The operator API (/api/operator) Capsid Admin reaches Foxhound through. Backups and run-job are Capsid Admin's,
// so they are not admin API routes. run_job runs only RUN_NOW_JOBS: nothing that moves money, submits a dispute or
// mails a merchant.
import { rateLimiterOf } from "~/lib/bindings.server";
import { operatorJobTools } from "@dustinedwards/site-runtime/cron";
import { operatorResponse } from "@dustinedwards/site-runtime/operator";

import { d1BackupStatus } from "~/lib/backup/d1-backup";
import { RUN_NOW_JOBS } from "~/lib/cron/registry";
import { CRON_HISTORY, runJobNowList } from "~/lib/cron/run";

/** Closed (503) until OPERATOR_TOKEN is set. */
export function operatorReply(request: Request, env: Env): Promise<Response> {
  return operatorResponse(request, {
    token: env.OPERATOR_TOKEN,
    limiter: rateLimiterOf(env),
    tools: operatorJobTools({
      db: env.DB,
      jobs: () => runJobNowList(env, RUN_NOW_JOBS),
      backupStatus: () => d1BackupStatus(env),
      files: ["media", "evidence"],
      history: CRON_HISTORY,
    }),
  });
}
