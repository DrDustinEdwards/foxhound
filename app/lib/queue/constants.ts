export const EMAIL_EVENTS_QUEUE_NAME = "foxhound-email-events";
/** The cron sends one message per account, so each spends its own invocation's subrequest budget. */
export const AUDIT_QUEUE_NAME = "foxhound-audit";
/** Mirrors max_retries on the consumer in cloudflare.config.ts; past it is the last delivery, which alerts. */
export const AUDIT_QUEUE_MAX_RETRIES = 3;
/** Cloudflare Queues' sendBatch limit. */
export const AUDIT_QUEUE_SEND_BATCH_MAX = 100;
