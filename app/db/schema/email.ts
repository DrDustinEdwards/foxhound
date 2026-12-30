import { sql } from "drizzle-orm";
import { check, index, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

import { id, ts } from "./columns";
import { recoverySteps, winBackSteps } from "./recovery";
import { accountRef, optionalAccountRef } from "./tenancy";

export const emailSends = sqliteTable(
  "email_sends",
  {
    id: id(),
    accountId: optionalAccountRef(),
    recoveryStepId: text("recovery_step_id").references(() => recoverySteps.id),
    winBackStepId: text("win_back_step_id").references(() => winBackSteps.id),
    queueMessageId: text("queue_message_id"),
    template: text("template"),
    recipientHash: text("recipient_hash"),
    status: text("status").notNull(),
    providerMessageId: text("provider_message_id"),
    error: text("error"),
    sentAt: ts("sent_at"),
    /** The cron run that sent this (cronRunId in app/lib/admin/crons.ts). No foreign key: sends outlive the run log's retention. */
    cronRunId: text("cron_run_id"),
    /** THE SEND CLAIM (EmailJob.idempotencyKey): written `pending` BEFORE the provider call, so a retry after a killed worker finds it. Suppressed and blocked rows carry a null key: a row blocked by the live-send flag would otherwise skip the send forever once the merchant is switched on. */
    idempotencyKey: text("idempotency_key"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [
    index("email_sends_account_idx").on(t.accountId),
    // Retention sweep predicate (cron/retention.ts); without it every daily sweep reads the whole table.
    index("email_sends_created_idx").on(t.createdAt),
    // The held win-back step's one blocked row is found by this (dispatch alreadyBlocked); also the foreign key's child index.
    index("email_sends_win_back_step_idx")
      .on(t.winBackStepId)
      .where(sql`${t.winBackStepId} is not null`),
    uniqueIndex("email_sends_idempotency_uq")
      .on(t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
  ],
);

// site-runtime ./cron-alert's ALERTS_SQL, written and read only by alertOnce and cronAlert.
export { alertsSent } from "@dustinedwards/site-runtime/drizzle";

export const engagementEvents = sqliteTable(
  "engagement_events",
  {
    id: id(),
    accountId: optionalAccountRef(),
    emailSendId: text("email_send_id").references(() => emailSends.id),
    recoveryStepId: text("recovery_step_id").references(() => recoverySteps.id),
    // click is the billable engagement standard; open feeds Intelligence only (PRICING.md)
    eventType: text("event_type").notNull(),
    // idempotency: one row per first-party hit event
    idempotencyKey: text("idempotency_key").notNull(),
    targetUrl: text("target_url"),
    occurredAt: ts("occurred_at").notNull(),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [
    index("engagement_events_account_idx").on(t.accountId),
    // Retention sweep predicate (cron/retention.ts); without it every daily sweep reads the whole table.
    index("engagement_events_occurred_idx").on(t.occurredAt),
    // The email_sends sweep and the account scrub both ask which events point at a send.
    index("engagement_events_email_send_idx").on(t.emailSendId),
    uniqueIndex("engagement_events_idempotency_uq").on(t.idempotencyKey),
    check("engagement_events_type_ck", sql`${t.eventType} in ('open', 'click')`),
  ],
);

/** One person's opt-out from ONE account's email: unsubscribing from a merchant says nothing about the others. The
 *  row outlives the account, so a merchant who links again under a new account still may not write to them. */
export const emailOptOuts = sqliteTable(
  "email_opt_outs",
  {
    id: id(),
    accountId: accountRef(),
    /** Stored lowercase. */
    email: text("email").notNull(),
    optedOutAt: ts("opted_out_at").notNull(),
  },
  (t) => [uniqueIndex("email_opt_outs_email_account_uq").on(t.email, t.accountId)],
);

/** Addresses no account may write to (email/suppression.ts). An "unsubscribe" row that names an account is from before
 *  email_opt_outs and speaks for that account alone. */
export const emailSuppressions = sqliteTable(
  "email_suppressions",
  {
    id: id(),
    /** Stored lowercase. */
    email: text("email").notNull(),
    token: text("token").notNull(),
    suppressedAt: ts("suppressed_at"),
    accountId: optionalAccountRef(),
    reason: text("reason"),
  },
  (t) => [
    index("email_suppressions_account_idx").on(t.accountId),
    // One row per address: a hard bounce or a complaint stops mail to it from every account. A redelivered event
    // collapses on this unique index.
    uniqueIndex("email_suppressions_email_uq").on(t.email),
  ],
);
