import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

import { id, json, ts } from "./columns";
import { accountRef, apiKeys } from "./tenancy";

/** One connected tool: a webhook endpoint, a Zapier hook, a Slack channel or a helpdesk workspace. */
export const integrations = sqliteTable(
  "integrations",
  {
    id: id(),
    accountId: accountRef(),
    /** "webhook", or the tool's own name (KIND_LABELS in lib/integrations/tool-names.ts). */
    kind: text("kind").notNull(),
    /** What the merchant knows it by: an endpoint's host, a channel, a workspace. */
    label: text("label").notNull(),
    /** The other side's own id for a tool that calls us (an Intercom workspace, a Slack team), so its calls find the account. */
    externalId: text("external_id"),
    /** The event types sent to it, or null for one that only asks. The triggers in 0121 read this text. */
    events: json<string[]>("events"),
    /** Address, signing secret and token, sealed (lib/integrations/store.server.ts). */
    sealedConfig: text("sealed_config").notNull(),
    /** The integration key that made it: revoking the key ends it. */
    apiKeyId: text("api_key_id").references(() => apiKeys.id),
    createdAt: ts("created_at").notNull(),
    lastDeliveredAt: ts("last_delivered_at"),
    /** Since when every delivery has failed; null once one arrives. */
    failingSince: ts("failing_since"),
    disabledAt: ts("disabled_at"),
  },
  (t) => [
    index("integrations_account_idx").on(t.accountId),
    // One workspace or channel speaks for one account.
    uniqueIndex("integrations_kind_external_uq").on(t.kind, t.externalId),
  ],
);

/** What happened, written by triggers (0121 and 0129) inside the write that made it happen, and only for an account with a
 *  tool listening. No personal data: the payload is read from the subject when it is sent. */
export const accountEvents = sqliteTable(
  "account_events",
  {
    id: id(),
    accountId: accountRef(),
    /** EventType or PROGRESS (lib/integrations/events.ts). */
    type: text("type").notNull(),
    /** The failed payment's, dispute's, expiring card's or win-back's id. */
    subjectId: text("subject_id").notNull(),
    occurredAt: ts("occurred_at").notNull(),
  },
  (t) => [
    index("account_events_account_idx").on(t.accountId, t.occurredAt),
    index("account_events_subject_idx").on(t.subjectId),
    // The nightly retention delete finds old events by time alone.
    index("account_events_occurred_idx").on(t.occurredAt),
  ],
);

export const eventDeliveries = sqliteTable(
  "event_deliveries",
  {
    id: id(),
    accountId: accountRef(),
    eventId: text("event_id")
      .notNull()
      .references(() => accountEvents.id),
    integrationId: text("integration_id")
      .notNull()
      .references(() => integrations.id),
    attempts: integer("attempts").notNull().default(0),
    /** Null once delivered or given up. */
    nextAttemptAt: ts("next_attempt_at"),
    deliveredAt: ts("delivered_at"),
    /** The HTTP status or a short reason, never a body or an address. */
    lastResult: text("last_result"),
    /** The Slack message it wrote or redrew (its ts), so the subject's next event redraws the same one. */
    messageRef: text("message_ref"),
  },
  (t) => [
    index("event_deliveries_account_idx").on(t.accountId),
    index("event_deliveries_due_idx").on(t.nextAttemptAt),
    index("event_deliveries_integration_idx").on(t.integrationId),
    index("event_deliveries_event_idx").on(t.eventId),
  ],
);
