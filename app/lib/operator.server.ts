// The operator API: the door Capsid Admin reaches Foxhound through (/api/operator, site-runtime
// ./operator, one implementation on every site; workers/app.ts mounts it). Checking the backups,
// backing up now and running a scheduled job now are Capsid Admin's, for every site in one place,
// so they are not admin API routes here. run_job runs only RUN_NOW_JOBS (app/lib/cron/registry.ts):
// no job that moves money, submits a dispute or mails a merchant is runnable now.
import { rateLimiterOf } from "~/lib/bindings.server";
import { operatorJobTools } from "@dustinedwards/site-runtime/cron";
import { operatorResponse } from "@dustinedwards/site-runtime/operator";

import { d1BackupStatus } from "~/lib/backup/d1-backup";
import { RUN_NOW_JOBS } from "~/lib/cron/registry";
import { CRON_HISTORY, runJobNowList } from "~/lib/cron/run";

/** The OPERATOR_TOKEN bearer and the per-caller limiter, 30 calls a minute; closed (503) until the secret is set. */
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
