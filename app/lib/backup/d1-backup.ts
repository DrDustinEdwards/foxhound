import { createSiteBackup, type SiteBackupStatus } from "@dustinedwards/d1-dump";

import type { CronJobResult } from "~/lib/cron/run";

/**
 * Tables left OUT of the dump, because they hold live credentials or one-time
 * tokens and a backup copy is one more place a session could leak from (a
 * restore would also revive old sessions).
 *
 * d1-dump's credential-column check is on, so a new column named for a token,
 * secret, password or key hash fails the night until its table is listed here
 * or the column in BACKUP_CREDENTIAL_ALLOW with the reason it is safe.
 *
 * Also NOT BACKED UP here, and why:
 *  - EVIDENCE (foxhound-dispute-evidence): merchants' dispute files, not in this dump.
 *  - The Durable Objects: MONEY_WRITER serializes writes whose rows live in D1
 *    (its own storage holds no money state); CRON_LOCK holds leases and
 *    CRON_TICKER an alarm, both rebuilt on the next tick; RATE_LIMITER and
 *    AUTH_RATE_LIMITER hold counters that expire in minutes.
 *  - BACKUPS is the copy itself. There is no KV namespace bound.
 */
const BACKUP_EXCLUDED_TABLES = [
  "session",
  "verification",
  "account",
  "preview_links",
  "oauth_authorization_codes",
  "oauth_grants",
  // A pending Stripe App link: the install's sealed OAuth tokens, held thirty minutes at most until the app confirms.
  "stripe_app_link_claims",
  // A Stripe install approved before its person signed in: the same sealed tokens, held thirty minutes for that browser.
  "stripe_app_held_installs",
  // A hash of an address and where its browser came from, held a day for a signup.
  "signup_source_holds",
] as const;

/** Columns whose names read as credentials but are safe in a dump, each with the reason. */
const BACKUP_CREDENTIAL_ALLOW: Record<string, string> = {
  "stripe_connections.stripe_access_token": "AES-256-GCM ciphertext; the keys are Worker secrets",
  "stripe_connections.sender_dkim_private_key":
    "AES-256-GCM ciphertext, kept only until Amazon SES verifies the domain",
  "account_members.invite_token": "SHA-256 of a pending invite's token, expiring in 7 days",
  "email_suppressions.token":
    "an old unsubscribe link's token or a bounce event's id; the token only unsubscribes",
  "admin_impersonations.token_hash":
    "SHA-256 of a view-as session that expires in hours; the row is the audit of who viewed which merchant",
  "passkey.credential_id": "a passkey's public credential id",
  "ai_calls.prompt_tokens": "a count",
  "ai_calls.completion_tokens": "a count",
  "ai_calls_monthly.prompt_tokens": "a count",
  "ai_calls_monthly.completion_tokens": "a count",
  "mcp_writes.api_key_id": "a row id, not a key",
  "mcp_calls.api_key_id": "a row id, not a key",
  "admin_api_calls.api_key_id": "a row id, not a key",
  "integrations.api_key_id": "a row id, not a key",
};

/** Tables that must be in every dump; their absence means the dump is not real. */
const BACKUP_REQUIRED_TABLES = ["accounts", "stripe_connections", "failed_payments"] as const;

/** The backups bucket, or a clear error when the binding is missing. */
function requireBucket(env: Env) {
  if (!env.BACKUPS) {
    throw new Error(
      "BACKUPS R2 binding is not configured (cloudflare.config.ts r2_buckets should bind foxhound-backups)",
    );
  }
  return env.BACKUPS;
}

/**
 * The bucket copies beside the dumps, each under files/<name>/ by d1-dump's
 * backupFiles; each run goes on where the last stopped, and Capsid's nightly
 * off-account copy takes all of files/ to Amazon. MEDIA is the blog's media
 * library.
 */
const backup = createSiteBackup<Env>({
  bucket: requireBucket,
  dump: {
    // Gzipped, and 14 days here: the Amazon copy (capsid-backups) holds the weekly and monthly history.
    compress: true,
    retention: { policy: { daily: 14, weekly: 0, monthly: 0 } },

    exclude: [...BACKUP_EXCLUDED_TABLES],
    credentials: { allow: BACKUP_CREDENTIAL_ALLOW },
    required: [...BACKUP_REQUIRED_TABLES],
  },
  files: [
    { name: "media", source: (env) => env.MEDIA },
    { name: "evidence", source: (env) => env.EVIDENCE },
  ],
});

/**
 * The cron handler body, by d1-dump's runCheckedBackup: dump without the
 * marker, refuse a dump with no tables or no rows, a credential table in it or
 * a required table missing (BackupIncomplete, leaving it without the marker, so
 * a bad run is never the "latest" dump), then mark complete and prune.
 */
export async function runD1Backup(env: Env, now: Date): Promise<CronJobResult> {
  const { dump, pruned } = await backup.runBackup(env, now);
  const rows = dump.tables.reduce((sum, t) => sum + t.rows, 0);
  return {
    rowsProcessed: rows,
    message: `${dump.tables.length} tables, ${rows} rows, ${dump.excluded.length} excluded, pruned ${pruned.pruned}, locked ${pruned.locked}`,
  };
}

async function runFilesBackup(env: Env, name: string): Promise<CronJobResult> {
  const [run] = (await backup.runFilesBackup(env, [name])).files;
  return {
    rowsProcessed: (run?.copied ?? 0) + (run?.removed ?? 0),
    message: `${run?.copied} copied, ${run?.skipped} unchanged, ${run?.removed} removed${run?.complete ? ", pass complete" : ", resumes next run"}`,
  };
}

export const runMediaFilesBackup = (env: Env) => runFilesBackup(env, "media");
export const runEvidenceBackup = (env: Env) => runFilesBackup(env, "evidence");

/**
 * The unauthenticated health fields: age of the newest complete dump, with each
 * files copy's under `files`; any one's warning warns.
 */
export async function d1BackupStatus(env: Env, now = new Date()): Promise<SiteBackupStatus> {
  if (!env.BACKUPS) {
    return {
      last_ok: null,
      age_hours: null,
      warning: "no backup bucket is bound",
    } as SiteBackupStatus;
  }
  return backup.status(env, now);
}
