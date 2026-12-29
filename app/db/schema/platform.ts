import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import { id, ts, bool, json } from "./columns";
import { accounts, accountRef, optionalAccountRef } from "./tenancy";

export const outcomes = sqliteTable(
  "outcomes",
  {
    id: id(),
    accountId: accountRef(),
    product: text("product").notNull(),
    eventType: text("event_type").notNull(),
    eventData: json("event_data"),
    outcome: text("outcome"),
    outcomeAt: ts("outcome_at"),
    createdAt: ts("created_at"),
    // idempotency key; nullable for carried rows, required in app writes
    idempotencyKey: text("idempotency_key"),
    attributionKind: text("attribution_kind"),
    attributedRef: text("attributed_ref"),
  },
  (t) => [
    index("outcomes_account_idx").on(t.accountId),
    uniqueIndex("outcomes_idempotency_uq")
      .on(t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
  ],
);

export const webhookEvents = sqliteTable(
  "webhook_events",
  {
    id: id(),
    stripeEventId: text("stripe_event_id").notNull(),
    eventType: text("event_type").notNull(),
    receivedAt: ts("received_at").notNull(),
    accountId: text("account_id"),
    processed: bool("processed").notNull().default(false),
    errorMessage: text("error_message"),
    payload: json("payload").notNull(),
    processingStartedAt: ts("processing_started_at"),
  },
  (t) => [
    index("webhook_events_account_idx").on(t.accountId),
    // Retention sweep predicate (cron/retention.ts); without it every daily sweep reads the whole table.
    index("webhook_events_received_idx").on(t.receivedAt),
    // An event is claimed once PER ACCOUNT: a Stripe account linked again to a new Foxhound account (an earlier one
    // removed) must take the events the earlier one handled, in the history read at link time
    // (webhooks/missed-events.server.ts). A delivery to the same account again still fails here and is a duplicate.
    // Not partial, so a lookup by event id alone still reads an index.
    uniqueIndex("webhook_events_account_event_uq").on(t.stripeEventId, t.accountId),
    // A claim with no account (an event no connection could take) is still once per event: the index above counts
    // every NULL account as distinct.
    uniqueIndex("webhook_events_unrouted_event_uq")
      .on(t.stripeEventId)
      .where(sql`${t.accountId} is null`),
  ],
);

export const cronConfig = sqliteTable("cron_config", {
  cronName: text("cron_name").primaryKey(),
  enabled: bool("enabled").notNull().default(true),
  minIntervalMinutes: integer("min_interval_minutes"),
  updatedAt: ts("updated_at").notNull(),
});

// site-runtime ./cron's CRON_SQL and CRON_LOG_SQL, written by runJobs: one row per job (read by /health's cronCheck
// and the gates in app/lib/cron/run.ts) and each run kept (the admin Crons page, the alerts).
export { cronRunLog, cronRuns } from "@dustinedwards/site-runtime/drizzle";

// The outcome of each AI feature's last failed model call, kept by site-runtime's recordAiOutcome through d1FireStore
// (./routine) and read by /health's aiOutcomeCheck.
export const aiOutcomes = sqliteTable("ai_outcomes", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

/** Every money write's idempotency key, inserted in the write's own batch (app/lib/money/execute.ts), so the key and
 *  the data it guards commit together or not at all. `scope` is the name of the money-write Durable Object the write
 *  went through; the same key may stand under two scopes. */
export const moneyWriteKeys = sqliteTable(
  "money_write_keys",
  {
    scope: text("scope").notNull(),
    key: text("key").notNull(),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.scope, t.key] })],
);

export const adminAuditLog = sqliteTable("admin_audit_log", {
  id: id(),
  actorEmail: text("actor_email").notNull(),
  action: text("action").notNull(),
  // soft ref to Better Auth user.id
  targetUserId: text("target_user_id"),
  targetEmail: text("target_email"),
  metadata: json("metadata"),
  createdAt: ts("created_at").notNull(),
});

/** Admin "View as merchant" (read-only). One row per session an admin opens on a merchant's app. The browser holds only a random token; this row holds its SHA-256, so the cookie names no account and a leaked row cannot be replayed. app/lib/admin/impersonation.server.ts is the one reader and writer; the app shell resolves the account from a row that is open, unexpired, and whose admin still passes Cloudflare Access. */
export const adminImpersonations = sqliteTable(
  "admin_impersonations",
  {
    id: id(),
    tokenHash: text("token_hash").notNull(),
    adminEmail: text("admin_email").notNull(),
    accountId: accountRef(),
    startedAt: ts("started_at").notNull(),
    expiresAt: ts("expires_at").notNull(),
    endedAt: ts("ended_at"),
    // 'stopped' (the admin pressed Stop) or 'expired' (seen past expires_at).
    endReason: text("end_reason"),
  },
  (t) => [
    uniqueIndex("admin_impersonations_token_hash_uq").on(t.tokenHash),
    index("admin_impersonations_account_idx").on(t.accountId),
  ],
);

/**
 * Which merchant MCP key wrote what. Not admin_audit_log, which is platform-scoped, with no account or key.
 * FIELD NAMES, NEVER VALUES, so it is not a second copy of merchant content.
 * api_key_id is a SOFT REF: a revoked or reaped key must not take its history with it.
 */
export const mcpWrites = sqliteTable(
  "mcp_writes",
  {
    id: id(),
    accountId: accountRef(),
    /** api_keys.id */
    apiKeyId: text("api_key_id").notNull(),
    tool: text("tool").notNull(),
    fields: json<string[]>("fields"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [index("mcp_writes_account_idx").on(t.accountId)],
);

/**
 * Every MCP tool call, written at the door (lib/mcp/call-log.server.ts), so refused and unknown-tool calls are
 * logged too. APPEND-ONLY: triggers abort UPDATE and DELETE. The result is kept as an outcome, never the data read;
 * the Slack webhook URL is replaced in `arguments` and emails are masked in `error`.
 */
export const mcpCalls = sqliteTable(
  "mcp_calls",
  {
    id: id(),
    accountId: accountRef(),
    /** api_keys.id, a soft ref as on mcp_writes. */
    apiKeyId: text("api_key_id").notNull(),
    /** oauth_clients.id (or a metadata-document URL) the key was issued to; null for a key made in Settings. */
    clientId: text("client_id"),
    /** The tool name the call asked for, whether or not it exists. */
    tool: text("tool").notNull(),
    /** The arguments as sent, with credentials replaced. */
    arguments: json<Record<string, unknown>>("arguments"),
    /** ok | tool_error | protocol_error */
    outcome: text("outcome").notNull(),
    /** The error text the agent was given, emails masked; null on ok. */
    error: text("error"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [
    index("mcp_calls_account_idx").on(t.accountId, t.createdAt),
    // /admin/operations: the newest calls, and the last day's calls and failures.
    index("mcp_calls_created_idx").on(t.createdAt, t.outcome),
  ],
);

/**
 * Changes an admin AI asked for that start or change money. The Admin API may pause directly; resume, brake release,
 * cron enable, billing exemption and plan grant are only STAGED here until an admin confirms in /admin/staged,
 * which runs the same helper as the matching /admin screen. A pending row older than seven days cannot be confirmed,
 * and every transition writes admin_audit_log.
 */
export const stagedChanges = sqliteTable(
  "staged_changes",
  {
    id: id(),
    /** resume_account | release_brake | cron_enable | billing_exempt */
    kind: text("kind").notNull(),
    targetAccountId: text("target_account_id").references(() => accounts.id),
    targetCronName: text("target_cron_name"),
    /** Kind-specific values, for example { exempt: true }. */
    params: json<Record<string, unknown>>("params"),
    /** Why the requester wants it, as they said it. */
    note: text("note"),
    status: text("status").notNull().default("pending"),
    requestedBy: text("requested_by").notNull(),
    /** Where the request came from: "admin-api" today. */
    requestedVia: text("requested_via").notNull(),
    requestedAt: ts("requested_at").notNull(),
    decidedBy: text("decided_by"),
    decidedAt: ts("decided_at"),
    /** What applying it did, or why it failed. */
    result: json<Record<string, unknown>>("result"),
  },
  (t) => [index("staged_changes_status_idx").on(t.status, t.requestedAt)],
);

/** Every call to the Foxhound Admin API, one row each. APPEND-ONLY IN THE SCHEMA, as `mcp_calls` is: triggers abort any UPDATE or DELETE. Only calls that passed both credentials are logged; a refused call has no acting admin to name. */
export const adminApiCalls = sqliteTable(
  "admin_api_calls",
  {
    id: id(),
    actorEmail: text("actor_email").notNull(),
    /** api_keys.id of the admin key. Soft ref, as on mcp_writes. */
    apiKeyId: text("api_key_id").notNull(),
    method: text("method").notNull(),
    /** The path under /api/admin/v1, without the query. */
    path: text("path").notNull(),
    /** The query parameters and JSON body, as sent. */
    input: json<Record<string, unknown>>("input"),
    status: integer("status").notNull(),
    error: text("error"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [index("admin_api_calls_created_idx").on(t.createdAt)],
);

export const aiCalls = sqliteTable(
  "ai_calls",
  {
    id: id(),
    accountId: optionalAccountRef(),
    source: text("source").notNull(),
    model: text("model").notNull(),
    promptTokens: integer("prompt_tokens").notNull(),
    completionTokens: integer("completion_tokens").notNull(),
    costCents: integer("cost_cents").notNull(),
    // internal cost is USD; currency column present to satisfy the money+currency rule
    currency: text("currency").notNull().default("usd"),
    relatedId: text("related_id"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [index("ai_calls_account_idx").on(t.accountId)],
);

// ai_calls retention target: one row per (account, model, YYYY-MM); the retention sweeper aggregates aged raw rows (kept 90 days) here then deletes them in the same atomic batch. account_id is a soft aggregate key (no FK), storing "" for platform-level (null-account) calls so the unique index dedupes them too.
export const aiCallsMonthly = sqliteTable(
  "ai_calls_monthly",
  {
    id: id(),
    accountId: text("account_id").notNull(),
    model: text("model").notNull(),
    month: text("month").notNull(), // YYYY-MM (UTC)
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    costCents: integer("cost_cents").notNull().default(0),
    currency: text("currency").notNull().default("usd"),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [uniqueIndex("ai_calls_monthly_uq").on(t.accountId, t.model, t.month)],
);

// site-runtime ./not-found's daily 404 count per path.
export { page404Daily } from "@dustinedwards/site-runtime/drizzle";

/** The signup source a browser held when it asked for a sign-in email, under a hash of the address, for a day
 *  (app/lib/signup-source.server.ts). No account holds it, so it is not a tenant table. */
export const signupSourceHolds = sqliteTable("signup_source_holds", {
  emailHash: text("email_hash").primaryKey(),
  source: text("source").notNull(),
  createdAt: ts("created_at").notNull(),
});
