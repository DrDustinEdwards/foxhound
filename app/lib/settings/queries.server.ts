import { eq } from "drizzle-orm";

import type { Db } from "~/db";
import { accounts, stripeConnections } from "~/db";
import {
  activeConnectionWhere,
  activePrimaryConnectionWhere,
  verifiedSender,
} from "~/lib/stripe/connections.server";

type AccountRow = typeof accounts.$inferSelect;

/** The full account row, or null if the id does not resolve (the caller 404s). */
export async function getAccount(db: Db, accountId: string): Promise<AccountRow | null> {
  const rows = await db.select().from(accounts).where(eq(accounts.id, accountId)).limit(1);
  return rows[0] ?? null;
}

export interface SettingsConnection {
  id: string;
  name: string | null;
  stripeUserId: string;
  connectedAt: Date | null;
  disconnectedAt: Date | null;
}

/** The account's recovery switch (accounts.live_sends_enabled) as its screens read it. */
export interface RecoverySwitch {
  /** Off, with live Stripe connected: no customer is emailed and no card is retried. */
  off: boolean;
  /** Never on yet, so every failed payment waits for it (cron/due-steps.ts neverStartedCondition). */
  neverOn: boolean;
}

export async function readRecoverySwitch(db: Db, accountId: string): Promise<RecoverySwitch> {
  const [[account], connections] = await Promise.all([
    db
      .select({ on: accounts.liveSendsEnabled, startedAt: accounts.recoveryStartedAt })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1),
    db
      .select({ livemode: stripeConnections.livemode })
      .from(stripeConnections)
      .where(activeConnectionWhere(accountId)),
  ]);
  const off = account?.on === false && connections.some((c) => c.livemode);
  return { off, neverOn: off && account.startedAt === null };
}

/**
 * Every Stripe connection on the account, live and disconnected, oldest first, so the route can
 * tell "never connected" from "disconnected everything" (two different empty states).
 */
export async function listAccountConnections(
  db: Db,
  accountId: string,
): Promise<SettingsConnection[]> {
  return db
    .select({
      id: stripeConnections.id,
      name: stripeConnections.name,
      stripeUserId: stripeConnections.stripeUserId,
      connectedAt: stripeConnections.connectedAt,
      disconnectedAt: stripeConnections.disconnectedAt,
    })
    .from(stripeConnections)
    .where(eq(stripeConnections.accountId, accountId))
    .orderBy(stripeConnections.connectedAt, stripeConnections.id);
}

/** Each connection's stored Stripe account health (account.updated), by id,
 *  for the warning on /settings/stripe. Kept apart from listAccountConnections,
 *  whose shape the MCP tools return. */
export async function listConnectionHealth(db: Db, accountId: string) {
  return db
    .select({
      id: stripeConnections.id,
      chargesEnabled: stripeConnections.chargesEnabled,
      payoutsEnabled: stripeConnections.payoutsEnabled,
      disabledReason: stripeConnections.disabledReason,
      pastDueCount: stripeConnections.pastDueCount,
      currentDeadline: stripeConnections.currentDeadline,
    })
    .from(stripeConnections)
    .where(activeConnectionWhere(accountId));
}

interface SenderSettingsConnection {
  id: string;
  senderName: string | null;
  /** `reply_to_email`, the Reply-To on customer mail. */
  replyToEmail: string | null;
  /** `update_page_url`, the merchant's own page for changing a card. */
  updatePageUrl: string | null;
  /** The verified sending address, or null: mail then goes from Foxhound's. */
  sendFrom: string | null;
  stripeUserId: string;
  livemode: boolean;
  connectedAt: Date | null;
  /** When the account's history had all been read (webhooks/missed-events.server.ts readHistory), or null. */
  historyReadAt: Date | null;
}

/** The account's PRIMARY live connection and its sender name, or null. */
export async function getPrimarySenderConnection(
  db: Db,
  accountId: string,
): Promise<SenderSettingsConnection | null> {
  const rows = await db
    .select({
      id: stripeConnections.id,
      senderName: stripeConnections.senderName,
      replyToEmail: stripeConnections.replyToEmail,
      updatePageUrl: stripeConnections.updatePageUrl,
      sendFrom: verifiedSender,
      stripeUserId: stripeConnections.stripeUserId,
      livemode: stripeConnections.livemode,
      connectedAt: stripeConnections.connectedAt,
      historyReadAt: stripeConnections.historyReadAt,
    })
    .from(stripeConnections)
    .where(activePrimaryConnectionWhere(accountId))
    .limit(1);
  return rows[0] ?? null;
}

interface MerchantContext {
  merchantIndustry: string | null;
  primaryCustomerType: string | null;
  merchantMrrSelfReportedCents: number | null;
}

/** The three merchant-context fields, and only those (an MCP tool returns them). */
export async function getMerchantContext(
  db: Db,
  accountId: string,
): Promise<MerchantContext | null> {
  const rows = await db
    .select({
      merchantIndustry: accounts.merchantIndustry,
      primaryCustomerType: accounts.primaryCustomerType,
      merchantMrrSelfReportedCents: accounts.merchantMrrSelfReported,
    })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  return rows[0] ?? null;
}

interface PrimaryBrandVoices {
  id: string;
  /** The general `brand_voice`, the third rung of resolveBrandVoice. */
  general: string | null;
  soft: string | null;
  expired: string | null;
  network: string | null;
  fraud: string | null;
  /** `brand_voice_samples` as stored; read with readVoiceSamples. */
  samples: string | null;
}

/** The account's PRIMARY live connection and its four per-category voices, or null. */
export async function getPrimaryBrandVoices(
  db: Db,
  accountId: string,
): Promise<PrimaryBrandVoices | null> {
  const rows = await db
    .select({
      id: stripeConnections.id,
      general: stripeConnections.brandVoice,
      soft: stripeConnections.brandVoiceSoft,
      expired: stripeConnections.brandVoiceExpired,
      network: stripeConnections.brandVoiceNetwork,
      fraud: stripeConnections.brandVoiceFraud,
      samples: stripeConnections.brandVoiceSamples,
    })
    .from(stripeConnections)
    .where(activePrimaryConnectionWhere(accountId))
    .limit(1);
  return rows[0] ?? null;
}
