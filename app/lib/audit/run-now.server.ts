import { data, redirect } from "react-router";

import type { Db } from "~/db";
import { primaryConnection } from "~/lib/audit/monthly.server";
import { saveAuditRun } from "~/lib/audit/persist.server";
import { runFullAudit } from "~/lib/audit/run.server";
import { isIpWithinRateLimit } from "~/lib/http/rate-limit";
import { RATE_LIMIT_AUDIT } from "~/lib/http/rate-limit-buckets";
import { readAccountAuditSettings } from "~/lib/settings/audit-settings.server";
import { reachConnection } from "~/lib/stripe/connection-client";

import { errorMessage, logEvent, scrubText } from "@dustinedwards/site-runtime/log";

// A signed-in merchant's "Run audit": one run on the account's own primary connection, the access the merchant already
// granted (the Stripe App install, or a Connect grant made before the app), exactly as the monthly audit runs. It never
// sends the merchant through Stripe Connect: that path is the anonymous visitor's alone (/audit/connect), and Stripe's
// app review rejects an app whose own screens lead to Connect instead of the app install.

export type RunAuditNowResult =
  | { ok: true; runId: string }
  | { ok: false; reason: "no_connection" };

export async function runAuditNow(
  env: Env,
  db: Db,
  accountId: string,
  now: Date = new Date(),
): Promise<RunAuditNowResult> {
  const connection = await primaryConnection(db, accountId);
  if (!connection) return { ok: false, reason: "no_connection" };
  const { lookbackDays } = await readAccountAuditSettings(db, accountId);
  const { result, summary } = await runFullAudit(
    env,
    await reachConnection(env, connection),
    connection.stripeUserId,
    lookbackDays,
    now,
  );
  const runId = await saveAuditRun(env, result, {
    accountId,
    isAuthenticated: true,
    summary: summary.summary,
    now,
  });
  return { ok: true, runId };
}

/**
 * The /audit/dashboard action's Run audit post: the saved run on success, /connect (the Stripe App install) for an
 * account with no reachable connection, else the failure the page shows beside the button.
 */
export async function runAuditPost(env: Env, db: Db, accountId: string, request: Request) {
  const allowed = await isIpWithinRateLimit(env, request, "audit-run", RATE_LIMIT_AUDIT);
  if (!allowed) return data({ ok: false as const, run: "rate_limited" as const }, { status: 429 });
  try {
    const run = await runAuditNow(env, db, accountId);
    return redirect(run.ok ? `/audit/results/${run.runId}` : "/connect");
  } catch (err) {
    logEvent(
      "audit_run_failed",
      { accountId, error: scrubText(errorMessage(err)) },
      { level: "error" },
    );
    return data({ ok: false as const, run: "failed" as const }, { status: 500 });
  }
}
