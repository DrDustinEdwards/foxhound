import { and, eq, sql } from "drizzle-orm";

import type { Db } from "~/db";
import { accounts, stripeConnections } from "~/db";

// Settings writes are plain updates, not money writes (they gate no billing and claim no webhook), so
// not through the money-write DO. Builders return the statement unexecuted, for the caller's batch.
//
// SECURITY: a connectionId arrives from a client-POSTed field, so every connection write pins
// account_id too (ownConnection): tenant isolation is DB-enforced, and a foreign id matches zero rows.

/** One connection, only when it is this account's. */
export function ownConnection(accountId: string, connectionId: string) {
  return and(eq(stripeConnections.id, connectionId), eq(stripeConnections.accountId, accountId));
}

export function buildAccountProfileUpdate(db: Db, accountId: string, input: { name: string }) {
  return db.update(accounts).set({ name: input.name }).where(eq(accounts.id, accountId));
}

interface NotificationSettingsInput {
  notificationEmail: string | null;
  slackWebhookUrl: string | null;
  slackNotificationsEnabled: boolean;
  digestEnabled: boolean;
  recoveryNotificationsEnabled: boolean;
  sequenceCompleteNotificationsEnabled: boolean;
}

export function buildNotificationSettingsUpdate(
  db: Db,
  accountId: string,
  input: NotificationSettingsInput,
) {
  return db.update(accounts).set(input).where(eq(accounts.id, accountId));
}

interface FeatureSettingsInput {
  winbackNotificationsEnabled: boolean;
  expiringCardNotificationsEnabled: boolean;
  liveSendsEnabled?: boolean;
  oneTimeEmailsEnabled?: boolean;
}

export function buildFeatureSettingsUpdate(db: Db, accountId: string, input: FeatureSettingsInput) {
  return db
    .update(accounts)
    .set({
      winbackNotificationsEnabled: input.winbackNotificationsEnabled,
      expiringCardNotificationsEnabled: input.expiringCardNotificationsEnabled,
      ...(input.liveSendsEnabled === undefined
        ? {}
        : {
            liveSendsEnabled: input.liveSendsEnabled,
            // Stamped once, the first time it is on; turning it off stamps an account that was on before this column.
            recoveryStartedAt: input.liveSendsEnabled
              ? sql`coalesce(${accounts.recoveryStartedAt}, ${Date.now()})`
              : sql`case when ${accounts.liveSendsEnabled} then coalesce(${accounts.recoveryStartedAt}, ${Date.now()}) else ${accounts.recoveryStartedAt} end`,
          }),
      ...(input.oneTimeEmailsEnabled === undefined
        ? {}
        : { oneTimeEmailsEnabled: input.oneTimeEmailsEnabled }),
    })
    .where(eq(accounts.id, accountId));
}

interface IntelligenceContextInput {
  merchantIndustry: string | null;
  primaryCustomerType: string | null;
  merchantMrrSelfReportedCents: number | null;
}

export function buildIntelligenceContextUpdate(
  db: Db,
  accountId: string,
  input: IntelligenceContextInput,
) {
  return db
    .update(accounts)
    .set({
      merchantIndustry: input.merchantIndustry,
      primaryCustomerType: input.primaryCustomerType,
      merchantMrrSelfReported: input.merchantMrrSelfReportedCents,
    })
    .where(eq(accounts.id, accountId));
}

/** The general brand voice, which lives on the connection (one row per connected Stripe account). */
export function buildBrandVoiceUpdate(
  db: Db,
  accountId: string,
  connectionId: string,
  brandVoice: string | null,
) {
  return db
    .update(stripeConnections)
    .set({ brandVoice })
    .where(ownConnection(accountId, connectionId));
}

/** Writes `brand_voice_samples` (the stored JSON, or NULL) and nothing else. */
export function buildVoiceSamplesUpdate(
  db: Db,
  accountId: string,
  connectionId: string,
  brandVoiceSamples: string | null,
) {
  return db
    .update(stripeConnections)
    .set({ brandVoiceSamples })
    .where(ownConnection(accountId, connectionId));
}

interface SenderSettingsInput {
  /** Null is a real state, not a gap: the From header falls back to the account's name and delivers. */
  senderName: string | null;
  /** `reply_to_email`. */
  replyToEmail?: string | null;
  /** `update_page_url`. */
  updatePageUrl?: string | null;
}

/** Writes `sender_name`, and `reply_to_email` and `update_page_url` when the input carries them, and NOTHING ELSE. */
export function buildSenderSettingsUpdate(
  db: Db,
  accountId: string,
  connectionId: string,
  input: SenderSettingsInput,
) {
  return db
    .update(stripeConnections)
    .set({
      senderName: input.senderName,
      // Drizzle leaves an undefined column out of the SET.
      replyToEmail: input.replyToEmail,
      updatePageUrl: input.updatePageUrl,
    })
    .where(ownConnection(accountId, connectionId));
}

interface CategoryVoicesInput {
  soft: string | null;
  expired: string | null;
  network: string | null;
  fraud: string | null;
}

/** Writes the FOUR per-category voice columns and nothing else; the general `brand_voice` is not touched. */
export function buildCategoryVoicesUpdate(
  db: Db,
  accountId: string,
  connectionId: string,
  input: CategoryVoicesInput,
) {
  return db
    .update(stripeConnections)
    .set({
      brandVoiceSoft: input.soft,
      brandVoiceExpired: input.expired,
      brandVoiceNetwork: input.network,
      brandVoiceFraud: input.fraud,
    })
    .where(ownConnection(accountId, connectionId));
}
