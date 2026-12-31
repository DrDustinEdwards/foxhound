// No hardcoded fees, timings, limits or enum values in business logic. Enum sets mirror the CHECK constraints in app/db/schema/.

/** Every link to the Stripe App listing reads this. */
export const STRIPE_APP_LISTING_URL = "https://marketplace.stripe.com/apps/foxhound";
export const SOCIAL_LINKS = [
  { to: "https://x.com/usefoxhound", label: "X" },
  { to: "https://bsky.app/profile/foxhoundapp.com", label: "Bluesky" },
];

/** The published template (integrations/grok-bot/README.md). */
export const GROK_BOT_URL = "https://x.ai/bot/PENDING";

export const CHROME_EXTENSION_URL =
  "https://chromewebstore.google.com/detail/bhinlaiepojpnpdiloobgilmcmifiikj";

export const SUPPORT_EMAIL = "support@foxhoundapp.com";

/** Pay-on-lift: only Foxhound-attributed recoveries. */
export const RECOVERY_FEE_BPS = 2000;
export const DISPUTE_FEE_BPS = 2000;
/** USD minor units, per dispute; converted on the resolution day for other currencies (dispute-cap.ts). */
export const DISPUTE_FEE_CAP_CENTS = 50_000;

/** The monthly billing cron's fields, here so client code needs no .server import. */
export const BILLING_RUN_DAY_OF_MONTH = 1;
export const BILLING_RUN_HOUR_UTC = 4;

/** Per platform fee invoice; the age cap usually binds first. */
export const FEE_INVOICE_MAX_RETRY_ATTEMPTS = 4;
/** The sweep runs monthly, so this allows two or three retries. */
export const FEE_INVOICE_MAX_RETRY_AGE_DAYS = 90;

/** Excluded from all billing; demo seeding must use this prefix. */
export const DEMO_ACCOUNT_ID_PREFIX = "demo_";

export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** How long before a recovery a click can still be its cause; outside it the recovery is free `stripe_baseline`. */
export const EMAIL_ENGAGEMENT_WINDOW_DAYS = 14;
export const EMAIL_ENGAGEMENT_WINDOW_MS = EMAIL_ENGAGEMENT_WINDOW_DAYS * DAY_MS;

/** Billable only once this old (refund window). */
export const RECOVERY_MATURITY_DAYS = 30;
export const RECOVERY_MATURITY_MS = RECOVERY_MATURITY_DAYS * DAY_MS;

export const FAILED_PAYMENT_STATUS_ACTIVE = "active";

/** Terminal: every step ran. Written only by the tick's exhausted-sequence sweep. */
export const FAILED_PAYMENT_STATUS_UNRECOVERED = "failed_unrecovered";

/** Terminal: a merchant stopped it. status has no CHECK, so this vocabulary alone enforces it. */
export const FAILED_PAYMENT_STATUS_CANCELLED = "cancelled";

/** Stripe's Smart Retries own it; Foxhound plans nothing. The churn guard keys on this row. */
export const FAILED_PAYMENT_STATUS_STRIPE_RETRYING = "stripe_retrying";

/** A one-time payment waiting because its customer is already being emailed about another, so it has no steps yet. The
 *  recovery tick starts it when that sequence ends (cron/one-time-waiting.ts). */
export const FAILED_PAYMENT_STATUS_WAITING = "waiting";

/** One constant, so the churn guard and intake dedupe widen together. */
export const LIVE_FAILED_PAYMENT_STATUSES = [
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_STRIPE_RETRYING,
] as const;

/** A customer who pays after exhaustion or "Stop recovery" has genuinely paid. */
export const RECOVERABLE_FAILED_PAYMENT_STATUSES = [
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_WAITING,
  FAILED_PAYMENT_STATUS_UNRECOVERED,
  FAILED_PAYMENT_STATUS_CANCELLED,
  FAILED_PAYMENT_STATUS_STRIPE_RETRYING,
] as const;

/** Merchant-asserted. Never billable. */
export const MANUAL_ATTRIBUTION_KIND = "manual";

export const ATTRIBUTION_KINDS = [
  "foxhound_retry",
  "email_engaged",
  "card_update",
  "stripe_baseline",
  MANUAL_ATTRIBUTION_KIND,
] as const;
export type AttributionKind = (typeof ATTRIBUTION_KINDS)[number];

export const BILLABLE_ATTRIBUTION_KINDS = [
  "foxhound_retry",
  "email_engaged",
  "card_update",
] as const;

export type DisputeState =
  | "draft"
  | "pending_review"
  | "approved"
  | "submitted"
  | "resolved_won"
  | "resolved_lost"
  // A closed warning_* inquiry: no ruling, nothing billable.
  | "inquiry_closed";

// Dispute evidence limits; the page's limits line is built from these.
/** Across all of a dispute's files: Stripe's limit (docs.stripe.com/disputes/best-practices). */
export const DISPUTE_EVIDENCE_MAX_TOTAL_BYTES = 4_500_000;
export const DISPUTE_EVIDENCE_ALLOWED_TYPES = [
  "image/jpeg",
  "image/png",
  "application/pdf",
] as const;
export type DisputeEvidenceFileType = (typeof DISPUTE_EVIDENCE_ALLOWED_TYPES)[number];

export type BillingLineItemType = "recovery_fee" | "dispute_fee" | "adjustment" | "credit";

// Every model id lives here; the ai_calls cost map must cover each.
export const MODEL_RECOVERY_EMAIL = "claude-sonnet-5-6";
export const MODEL_MARKETING_EMAIL_SAMPLE = "claude-haiku-5-5";
export const MODEL_AUDIT_SUMMARY = "claude-haiku-5-5";
export const AUDIT_SUMMARY_MAX_TOKENS = 300;

// SILENT-FIRST (PRICING.md): a silent retry precedes the first customer email on retryable declines.
export const STEP_TIMING_RETRY_EARLY_HOURS = 4;
export const STEP_TIMING_RETRY_4HR_HOURS = 4;
export const STEP_TIMING_EMAIL_DAY1_HOURS = 1;
export const STEP_TIMING_SOFT_EMAIL_DAY1_HOURS = STEP_TIMING_RETRY_EARLY_HOURS + 1;
export const STEP_TIMING_RETRY_DAY2_HOURS = 48;
export const STEP_TIMING_NETWORK_RETRY_DAY2_HOURS = 24;
export const STEP_TIMING_EMAIL_DAY3_HOURS = 72;
export const STEP_TIMING_NETWORK_EMAIL_DAY3_HOURS = 48;
export const STEP_TIMING_EMAIL_DAY7_HOURS = 168;
export const STEP_TIMING_EMAIL_DAY14_HOURS = 336;
export const STEP_TIMING_RETRY_DAY21_HOURS = 504;
export const STEP_TIMING_EMAIL_DAY30_HOURS = 720;
export const STEP_TIMING_FRAUD_EMAIL_DAY1_HOURS = 2;
/** A sequence ends this long before the next invoice (recovery/schedule.ts fitToPeriod). */
export const PERIOD_END_MARGIN_HOURS = 24;
/** Between steps moved earlier to fit the billing period. */
export const MIN_FITTED_STEP_GAP_HOURS = 48;
// Revoked: one cancel-or-update email, the only step.
export const STEP_TIMING_REVOKED_EMAIL_HOURS = 2;

export const WINBACK_STEP1_HOURS = 1;
export const WINBACK_STEP2_HOURS = 96;
export const WINBACK_STEP3_HOURS = 336;

/** Skip win-back if a failed payment of the customer resolved this recently before canceling. */
export const WINBACK_RECENT_RESOLVED_DAYS = 7;

/** Step 1 delay without the `winback_priority` flag. */
export const WINBACK_UNFLAGGED_STEP1_HOURS = 4;

/** The `customer_context.health_factors.recommended_action` value the win-back gate reads. */
export const WINBACK_PRIORITY_ACTION = "winback_priority";

// About 17.25 hours in all.
export const SEND_MAX_ATTEMPTS = 5;
/** Indexed by attempt_count - 1; the last repeats. */
export const SEND_RETRY_BACKOFF_MINUTES = [15, 60, 240, 720] as const;

/** A retry step waits this many ticks for a connected-account token (usually transient) before `retry_no_connection`. */
export const RETRY_TOKEN_MAX_ATTEMPTS = 3;
/** Per invoice and card, Stripe's and Foxhound's tries together; Stripe advises no more than eight (docs.stripe.com/declines/card). */
export const MAX_CARD_ATTEMPTS_PER_INVOICE = 8;

// "unknown" fails closed: no auto-retry.
export const DECLINE_CATEGORIES = [
  "soft",
  "network",
  "expired",
  "fraud",
  "revoked",
  "unknown",
] as const;
export type DeclineCategory = (typeof DECLINE_CATEGORIES)[number];

/** Also how long after a sequence ran out a newly saved card is still charged; matches the longest schedule (EMAIL_DAY30). */
export const CARD_UPDATE_TOKEN_MAX_AGE_MS = 30 * DAY_MS;
/** Outlives the tick period and the 15-minute invocation cap, so an expired lease means a dead holder. */
export const CRON_LOCK_LEASE_MS = 16 * MINUTE_MS;
/** Per lock peek on /admin/operations. */
export const CRON_LOCK_PEEK_TIMEOUT_MS = 2000;
/** Already-expired cards belong to dunning. */
export const EXPIRING_CARD_DAYS_AHEAD = 30;
/** To pay a fee invoice; past it new work stops (billing/overdue.ts). */
export const INVOICE_DAYS_UNTIL_DUE = 7;

/** The oldest failure still chased when recovery is first turned on, and how long after it a late sequence may run. */
export const RECOVERY_MAX_AGE_DAYS = 30;
/** The same for one-time payments, which customers give up on within days. */
export const ONE_TIME_MAX_AGE_DAYS = 7;
/** A later start than this shortens the sequence (recovery/schedule.ts). */
export const LATE_START_DAYS = 7;

/** accounts.live_sends_enabled: off, no customer is emailed and no card retried. The docs use this name. */
export const RECOVERY_SWITCH_LABEL = "Email customers and retry cards";
/** accounts.one_time_emails_enabled; the master switch still gates every send. */
export const ONE_TIME_EMAILS_TOGGLE_LABEL = "Email customers about failed one-time payments";
/** accounts.winback_notifications_enabled. */
export const WINBACK_TOGGLE_LABEL = "Email customers who cancel an offer to restart";
export const EXPIRING_CARD_TOGGLE_LABEL = `Email customers ${EXPIRING_CARD_DAYS_AHEAD} days before their card expires`;

/** UTC. MUST match cloudflare.config.ts triggers.crons exactly. */
export const CRON_SCHEDULE_DAILY = "0 3 * * *"; // 03:00 UTC, retention sweeps
export const CRON_SCHEDULE_MONTHLY = "0 4 1 * *"; // 04:00 UTC on the 1st, billing run
// MON, not 1: Cloudflare numbers weekdays 1 = Sunday.
export const CRON_SCHEDULE_WEEKLY = "0 8 * * MON";
/** An hour after billing. A new cron expression also goes in cloudflare.config.ts triggers and alerts.server.ts's SCHEDULE_PERIOD_MS. */
export const CRON_SCHEDULE_MONTHLY_AUDIT = "0 9 1 * *";
/** A new expression needs the same three places as above, plus CADENCE_LABEL. */
export const CRON_SCHEDULE_EXPIRING_CARDS = "0 9 * * *";
/** Also bounds how long the brake takes to stop the next run. */
export const CRON_SCHEDULE_RECOVERY_TICK = "*/5 * * * *";
/** site-api upkeep: failed hooks and the trash. */
export const CRON_SCHEDULE_MINUTE = "* * * * *";
export const CRON_TICKER_INSTANCE_NAME = "five-minute-ticker";
/** A step spends ~4-5 subrequests of the Worker's ~1000. Also limits queryExhaustedSequences. */
export const RECOVERY_TICK_LIMIT = 100;
/** How long a retry held because the connection's charges are off waits before the tick reads it again. */
export const CHARGES_OFF_RECHECK_MS = 60 * 60 * 1000;

/** Above this many payments, a bulk money action asks for confirmation. */
export const BULK_ACTION_CONFIRM_THRESHOLD = 25;

/** Over it, refused whole: trimming would act on a set the merchant never chose. */
export const BULK_ACTION_MAX_PER_SUBMISSION = 100;

export const BULK_ACTION_CONCURRENCY = 5;
/** Here because the registry imports the tick. */
export const RECOVERY_TICK_CRON_NAME = "recovery-tick";
/** Older raw rows are swept; ai_calls is aggregated monthly first. */
export const RETENTION_ENGAGEMENT_DAYS = 180;
export const RETENTION_EMAIL_SENDS_DAYS = 180;
export const RETENTION_WEBHOOK_EVENTS_DAYS = 90;
/** Events sent to connected tools, and their deliveries. */
export const RETENTION_ACCOUNT_EVENTS_DAYS = 30;
export const RETENTION_HEALTH_SCORE_DAYS = 90;
export const RETENTION_PREDICTIONS_DAYS = 180;
export const RETENTION_CRON_LOG_DAYS = 90;
export const RETENTION_AI_CALLS_DAYS = 90;
/** The admin API call log; the database trigger refuses to delete a row younger than 30 days. */
export const RETENTION_ADMIN_API_CALLS_DAYS = 90;
/** A merchant's connector call log (Dustin, 2026-12-29); the database trigger refuses a younger row of a live account. */
export const RETENTION_MCP_CALLS_DAYS = 90;

export const RETENTION_PAGE_404_DAILY_DAYS = 90;
/** After the dispute closes (Dustin, 2026-12-03). */
export const RETENTION_DISPUTE_FILES_DAYS = 90;
/** Raw rows per table per tick. */
export const RETENTION_SWEEP_LIMIT = 5_000;
/** Pages of RETENTION_SWEEP_LIMIT one table gets in one run. */
export const RETENTION_SWEEP_MAX_PASSES = 20;

/** The free audit's window, and an account's until it picks another (settings/audit-settings.ts). */
export const AUDIT_LOOKBACK_DAYS = 90;
/** An assumption, not a measured rate; the results page says so. */
export const AUDIT_RECOVERY_ESTIMATE_PCT = 30;
/** Stripe's events API keeps 30 days, so the Card Updater ratio uses 30 on both sides. */
export const CAU_EVENT_RETENTION_DAYS = 30;
export const MIN_EXPIRED_DECLINES_FOR_CAU_ADVISORY = 3;

/**
 * Stripe customers scanned per sync run. No resumption cursor: an account over it rescans the same newest-first set
 * (AccountSyncResult.truncated shows it in cron_run_log).
 */
export const INTELLIGENCE_MAX_CUSTOMERS_SCANNED = 2000;
/** All accounts' Stripe reads in one run, inside the ten minutes its cron is given (cron/run.ts). Past an account's share
 *  the scan stops as if it had reached the cap above, rather than being killed with nothing written. */
export const INTELLIGENCE_SYNC_BUDGET_MS = 8 * MINUTE_MS;
export const INTELLIGENCE_MAX_INVOICES_PER_CUSTOMER = 24;
export const INTELLIGENCE_MAX_CHARGES_PER_CUSTOMER = 100;

/** Health score 0-100, higher is healthier. */
export const HEALTH_SCORE_AT_RISK_THRESHOLD = 40;

/** What health alerts and the critical customers check watch. */
export const CRITICAL_HEALTH_SCORE_MAX = 33;
export const PREDICTION_HORIZON_DAYS = 30;
/** Per nightly narrative. */
export const INTELLIGENCE_NARRATIVE_TOP_N = 10;
/** Per account, held by the RATE_LIMITER Durable Object. */
export const INTELLIGENCE_REPORT_HOURLY_LIMIT = 5;
/** In picker order. alerts.metric is free text, so this is the enum. */
export const ALERT_METRICS = [
  "recovery_rate_pct",
  "mrr_at_risk_cents",
  "active_sequences",
  "emails_sent_7d",
  "open_disputes_count",
  "disputes_due_48h",
  "dispute_amount_at_stake_cents",
  "high_risk_customers_count",
  "intelligence_mrr_at_risk_cents",
  "audit_leaking_cents",
  "audit_leaking_delta_cents",
] as const;
export type AlertMetric = (typeof ALERT_METRICS)[number];
/** alerts.direction is free text. */
export const ALERT_DIRECTIONS = ["above", "below"] as const;
export type AlertDirection = (typeof ALERT_DIRECTIONS)[number];

export const OAUTH_ACCESS_TOKEN_TTL_SECONDS = 3600;

/** From the last rotation. */
export const OAUTH_REFRESH_TOKEN_TTL_MS = 30 * DAY_MS;

/** RFC 6749 4.1.2's recommended ceiling. */
export const OAUTH_CODE_TTL_MS = 10 * MINUTE_MS;

/** Sending from a merchant's own domain is built but closed until Amazon SES is set up: set true with the three SES
 *  secrets (app/lib/email/ses.ts). The public pages read this. */
export const OWN_DOMAIN_SENDING_OPEN: boolean = false;

/** How many of a customer's recoveries and disputes a panel lists, newest first. */
export const PANEL_ROWS = 10;
