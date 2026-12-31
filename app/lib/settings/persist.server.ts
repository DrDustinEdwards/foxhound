import { and, eq, sql } from "drizzle-orm";

import type { Db } from "~/db";
import { accounts, stripeConnections } from "~/db";

// Settings writes are not money writes, so they skip the money-write DO. Builders return unexecuted statements.
//
// SECURITY: connectionId is client-POSTed, so every connection write pins account_id (ownConnection): a foreign
// id matches zero rows.

export function ownConnection(accountId: string, connectionId: string) {
  return and(eq(stripeConnections.id, connectionId), eq(stripeConnections.accountId, accountId));
}

export function buildAccountProfileUpdate(db: Db, accountId: string, input: { name: string }) {
  return db.update(accounts).set({ name: input.name }).where(eq(accounts.id, accountId));
}

interface NotificationSettingsInput {
  notificationEmail: string | null;
  /** Absent leaves the stored one. */
  slackWebhookUrl?: string | null;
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
            // Stamped once, the first time it is on; turning off stamps an account on since before this column.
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

/** A column left undefined is not written. */
interface IntelligenceContextInput {
  merchantIndustry?: string | null;
  primaryCustomerType?: string | null;
  merchantMrrSelfReportedCents?: number | null;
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

/** The general voice lives on the connection, one row per connected Stripe account. */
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
  /** Null is real: the From header falls back to the account's name. */
  senderName: string | null;
  replyToEmail?: string | null;
  updatePageUrl?: string | null;
}

/** Writes these columns and NOTHING ELSE. */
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

/** An undefined voice is not written. */
interface CategoryVoicesInput {
  soft?: string | null;
  expired?: string | null;
  network?: string | null;
  fraud?: string | null;
}

/** The general `brand_voice` is not touched. */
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
