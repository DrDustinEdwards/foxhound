import { CronTicker } from "@dustinedwards/site-runtime/cron-lock/durable-object";

import { runTickerJobs } from "~/lib/cron/ticker";

// One instance (CRON_TICKER_INSTANCE_NAME). The shared CronTicker owns the alarm; run() is Foxhound's jobs.
export class CronTickerDurableObject extends CronTicker<Env> {
  run() {
    return runTickerJobs(this.env);
  }
}
