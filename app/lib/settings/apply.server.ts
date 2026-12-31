import { formatCount } from "@drdustinedwards/site-helpers/text";
import { and, eq, not, type SQL, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import type { Db } from "~/db";
import { accounts, mcpWrites } from "~/db";
import { parseMoneyInput } from "@dustinedwards/site-runtime/money";
import { sealSlackWebhook } from "~/lib/notify/slack-webhook-secret.server";

import { normalizeLookback } from "./audit-settings";
import { accountMoneyCurrency } from "~/lib/intelligence/directory.server";
import { getMerchantContext } from "./queries.server";
import {
  buildFeatureSettingsUpdate,
  buildIntelligenceContextUpdate,
  buildNotificationSettingsUpdate,
} from "./persist.server";
import { DISPUTE_PRODUCT_DESCRIPTION_MAX_LENGTH } from "./dispute-description";
import { asBoolean, asLabel, asNotificationEmail, asOptionalText } from "./setting-input";
import { normalizeSlackWebhookUrl } from "./slack-webhook";
import { buildFirstStart } from "./start-recovery.server";

// THE ONE PLACE A SETTING IS VALIDATED AND WRITTEN, so forms and MCP write tools share bounds and refusals. A
// refusal is an outcome, never a throw.

/** `fields` is the column names touched: what the trace records and a tool reports. */
export type ApplyResult<T> =
  | { ok: true; fields: string[]; state: T }
  | { ok: false; error: string };

/** Omitted for a form. */
export interface WriteTrace {
  apiKeyId: string;
  tool: string;
  now: Date;
}

function traceInsert(db: Db, id: string, accountId: string, fields: string[], trace: WriteTrace) {
  return db.insert(mcpWrites).values({
    id,
    accountId,
    apiKeyId: trace.apiKeyId,
    tool: trace.tool,
    fields,
    createdAt: trace.now,
  });
}

export async function commit(
  db: Db,
  accountId: string,
  fields: string[],
  statement: BatchItem<"sqlite"> | [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]],
  trace: WriteTrace | undefined,
  /** For a write that may undo itself in its own batch: when this no longer holds, no trace is kept. */
  wrote?: SQL,
) {
  type Statements = [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]];
  const statements: Statements = Array.isArray(statement) ? [...statement] : [statement];
  if (trace) {
    const id = crypto.randomUUID();
    statements.push(traceInsert(db, id, accountId, fields, trace));
    if (wrote) {
      statements.push(db.delete(mcpWrites).where(and(eq(mcpWrites.id, id), not(wrote))));
    }
  }
  await db.batch(statements);
}

interface AuditSettingsState {
  lookbackDays: number;
  autoRun: boolean;
}

export async function applyAuditSettings(
  db: Db,
  accountId: string,
  input: { lookbackDays: unknown; autoRun: unknown },
  trace?: WriteTrace,
): Promise<ApplyResult<AuditSettingsState>> {
  const lookbackDays = normalizeLookback(input.lookbackDays);
  const autoRun = asBoolean(input.autoRun);
  const fields = ["audit_lookback_days", "audit_auto_run"];

  await commit(
    db,
    accountId,
    fields,
    db
      .update(accounts)
      .set({ auditLookbackDays: lookbackDays, auditAutoRun: autoRun })
      .where(eq(accounts.id, accountId)),
    trace,
  );
  return { ok: true, fields, state: { lookbackDays, autoRun } };
}

interface FeatureSettingsState {
  winbackNotificationsEnabled: boolean;
  expiringCardNotificationsEnabled: boolean;
  liveSendsEnabled?: boolean;
  oneTimeEmailsEnabled?: boolean;
}

/** The builder names the columns, so a caller passing another writes none. */
export async function applyFeatureSettings(
  db: Db,
  accountId: string,
  input: {
    winbackNotificationsEnabled: unknown;
    expiringCardNotificationsEnabled: unknown;
    liveSendsEnabled?: unknown;
    oneTimeEmailsEnabled?: unknown;
  },
  trace?: WriteTrace,
): Promise<ApplyResult<FeatureSettingsState>> {
  const state: FeatureSettingsState = {
    winbackNotificationsEnabled: asBoolean(input.winbackNotificationsEnabled),
    expiringCardNotificationsEnabled: asBoolean(input.expiringCardNotificationsEnabled),
  };
  const fields = ["winback_notifications_enabled", "expiring_card_notifications_enabled"];
  if (input.liveSendsEnabled !== undefined) {
    state.liveSendsEnabled = asBoolean(input.liveSendsEnabled);
    fields.push("live_sends_enabled");
  }
  if (input.oneTimeEmailsEnabled !== undefined) {
    state.oneTimeEmailsEnabled = asBoolean(input.oneTimeEmailsEnabled);
    fields.push("one_time_emails_enabled");
  }
  const update = buildFeatureSettingsUpdate(db, accountId, state);
  await commit(
    db,
    accountId,
    fields,
    // Before the switch: they apply only to an account whose recovery has never been on.
    state.liveSendsEnabled
      ? [...buildFirstStart(db, accountId, trace?.now ?? new Date()), update]
      : update,
    trace,
  );
  return { ok: true, fields, state };
}

interface DisputeSettingsState {
  productDescription: string | null;
  shipsPhysical: boolean;
  autoSubmit: boolean;
}

/** The user who turns auto-submit on is the standing approval its submissions record. */
interface DisputeSettingsActor {
  userId: string | null;
  email: string;
  now: Date;
}

/** Stripe's limit on an evidence text field. */
export const DISPUTE_PRODUCT_DESCRIPTION_ERROR = `Keep the product description under ${formatCount(DISPUTE_PRODUCT_DESCRIPTION_MAX_LENGTH)} characters.`;

/** The standing approval's column as it is while auto-submit is already on, else `value`. Decided in the write, so two
 *  saves at once cannot leave it on with nobody recorded. */
const keptOrNew = (column: SQLiteColumn, value: string | number | null) =>
  sql`case when ${accounts.disputeAutoSubmit} = 1 and ${accounts.disputeAutoSubmitAt} is not null then ${column} else ${value} end`;

/** Blank is stored as null, so "not set" is one value. */
export async function applyDisputeSettings(
  db: Db,
  accountId: string,
  /** `autoSubmit` absent leaves auto-submit and its approver as they are: a member's save, which may not change them. */
  input: { productDescription: unknown; shipsPhysical: unknown; autoSubmit?: unknown },
  actor: DisputeSettingsActor,
  trace?: WriteTrace,
): Promise<ApplyResult<DisputeSettingsState>> {
  const productDescription = asOptionalText(input.productDescription);
  if (productDescription && productDescription.length > DISPUTE_PRODUCT_DESCRIPTION_MAX_LENGTH) {
    return { ok: false, error: DISPUTE_PRODUCT_DESCRIPTION_ERROR };
  }
  const [current] = await db
    .select({ autoSubmit: accounts.disputeAutoSubmit })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  const keepsAutoSubmit = input.autoSubmit === undefined;
  const state: DisputeSettingsState = {
    productDescription,
    shipsPhysical: asBoolean(input.shipsPhysical),
    autoSubmit: keepsAutoSubmit ? current?.autoSubmit === true : asBoolean(input.autoSubmit),
  };
  const fields = ["dispute_product_description", "dispute_ships_physical", "dispute_auto_submit"];
  const optIn = keepsAutoSubmit
    ? {}
    : !state.autoSubmit
      ? {
          disputeAutoSubmit: false,
          disputeAutoSubmitByUserId: null,
          disputeAutoSubmitByEmail: null,
          disputeAutoSubmitAt: null,
        }
      : {
          disputeAutoSubmit: true,
          disputeAutoSubmitByUserId: keptOrNew(accounts.disputeAutoSubmitByUserId, actor.userId),
          disputeAutoSubmitByEmail: keptOrNew(accounts.disputeAutoSubmitByEmail, actor.email),
          disputeAutoSubmitAt: keptOrNew(accounts.disputeAutoSubmitAt, actor.now.getTime()),
        };
  await commit(
    db,
    accountId,
    fields,
    db
      .update(accounts)
      .set({
        disputeProductDescription: state.productDescription,
        disputeShipsPhysical: state.shipsPhysical,
        ...optIn,
      })
      .where(eq(accounts.id, accountId)),
    trace,
  );
  return { ok: true, fields, state };
}

export async function applyDisputesEnabled(
  db: Db,
  accountId: string,
  input: { enabled: unknown },
  trace?: WriteTrace,
): Promise<ApplyResult<{ enabled: boolean }>> {
  const state = { enabled: asBoolean(input.enabled) };
  const fields = ["disputes_enabled"];
  await commit(
    db,
    accountId,
    fields,
    db.update(accounts).set({ disputesEnabled: state.enabled }).where(eq(accounts.id, accountId)),
    trace,
  );
  return { ok: true, fields, state };
}

export interface NotificationSettingsState {
  notificationEmail: string | null;
  /** Only when the caller sent the field. */
  slackWebhookUrl?: string | null;
  slackNotificationsEnabled: boolean;
  digestEnabled: boolean;
  recoveryNotificationsEnabled: boolean;
  sequenceCompleteNotificationsEnabled: boolean;
}

export async function applyNotificationSettings(
  env: Env,
  db: Db,
  accountId: string,
  input: Record<string, unknown>,
  trace?: WriteTrace,
): Promise<ApplyResult<NotificationSettingsState>> {
  const writesWebhook = input.slackWebhookUrl !== undefined;
  const webhook = normalizeSlackWebhookUrl(
    typeof input.slackWebhookUrl === "string" ? input.slackWebhookUrl : "",
  );
  if (!webhook.ok) return { ok: false, error: webhook.error };
  const email = asNotificationEmail(input.notificationEmail);
  if (!email.ok) return email;

  const state: NotificationSettingsState = {
    notificationEmail: email.value,
    ...(writesWebhook ? { slackWebhookUrl: webhook.value } : {}),
    slackNotificationsEnabled: asBoolean(input.slackNotificationsEnabled),
    digestEnabled: asBoolean(input.digestEnabled),
    recoveryNotificationsEnabled: asBoolean(input.recoveryNotificationsEnabled),
    sequenceCompleteNotificationsEnabled: asBoolean(input.sequenceCompleteNotificationsEnabled),
  };
  const fields = [
    "notification_email",
    ...(writesWebhook ? ["slack_webhook_url"] : []),
    "slack_notifications_enabled",
    "digest_enabled",
    "recovery_notifications_enabled",
    "sequence_complete_notifications_enabled",
  ];
  // Stored sealed (slack-webhook-secret.server.ts); the returned state keeps what the caller sent.
  const stored = writesWebhook
    ? { ...state, slackWebhookUrl: await sealSlackWebhook(env, webhook.value) }
    : state;
  await commit(
    db,
    accountId,
    fields,
    buildNotificationSettingsUpdate(db, accountId, stored),
    trace,
  );
  return { ok: true, fields, state };
}

/** The agents' half of the form: the four switches. Where notices go is set only by a signed-in person, since a
 *  notice names the merchant's customers. */
export async function applyNotificationToggles(
  db: Db,
  accountId: string,
  input: Record<string, unknown>,
  trace?: WriteTrace,
) {
  const state = {
    slackNotificationsEnabled: asBoolean(input.slackNotificationsEnabled),
    digestEnabled: asBoolean(input.digestEnabled),
    recoveryNotificationsEnabled: asBoolean(input.recoveryNotificationsEnabled),
    sequenceCompleteNotificationsEnabled: asBoolean(input.sequenceCompleteNotificationsEnabled),
  };
  const fields = [
    "slack_notifications_enabled",
    "digest_enabled",
    "recovery_notifications_enabled",
    "sequence_complete_notifications_enabled",
  ];
  await commit(
    db,
    accountId,
    fields,
    db.update(accounts).set(state).where(eq(accounts.id, accountId)),
    trace,
  );
  return { ok: true as const, fields, state };
}

interface IntelligenceContextState {
  merchantIndustry: string | null;
  primaryCustomerType: string | null;
  merchantMrrSelfReportedCents: number | null;
}

export const MRR_ERROR = "Enter a monthly recurring revenue of zero or more, or leave it blank.";

/**
 * An absent field is left alone, so an agent updating one does not blank the others. `alongside` commits in the
 * same batch (the account page saves the name with these).
 */
export async function applyIntelligenceContext(
  db: Db,
  accountId: string,
  input: {
    merchantIndustry?: unknown;
    primaryCustomerType?: unknown;
    merchantMrrSelfReported?: unknown;
  },
  trace?: WriteTrace,
  alongside: BatchItem<"sqlite">[] = [],
): Promise<ApplyResult<IntelligenceContextState>> {
  const stored = await getMerchantContext(db, accountId);
  // Own account, from the credential, so there is no foreign id to refuse.
  if (!stored) return { ok: false, error: "This account no longer exists." };

  const fields: string[] = [];
  const state: IntelligenceContextState = { ...stored };

  if (input.merchantIndustry !== undefined) {
    const industry = asLabel(input.merchantIndustry, "the industry");
    if (!industry.ok) return industry;
    fields.push("merchant_industry");
    state.merchantIndustry = industry.value;
  }
  if (input.primaryCustomerType !== undefined) {
    const type = asLabel(input.primaryCustomerType, "the customer type");
    if (!type.ok) return type;
    fields.push("primary_customer_type");
    state.primaryCustomerType = type.value;
  }
  if (input.merchantMrrSelfReported !== undefined) {
    const raw =
      typeof input.merchantMrrSelfReported === "number"
        ? String(input.merchantMrrSelfReported)
        : typeof input.merchantMrrSelfReported === "string"
          ? input.merchantMrrSelfReported
          : "";
    const cents = parseMoneyInput(raw, await accountMoneyCurrency(db, accountId));
    // Blank clears; non-blank that would not parse is refused.
    if (cents === null && raw.trim().length > 0) return { ok: false, error: MRR_ERROR };
    fields.push("merchant_mrr_self_reported");
    state.merchantMrrSelfReportedCents = cents;
  }

  // Only the fields sent are written, so one save never rewrites another's from an earlier read.
  const sent = <T>(value: unknown, next: T) => (value === undefined ? undefined : next);
  const writes = [
    ...(fields.length > 0
      ? [
          buildIntelligenceContextUpdate(db, accountId, {
            merchantIndustry: sent(input.merchantIndustry, state.merchantIndustry),
            primaryCustomerType: sent(input.primaryCustomerType, state.primaryCustomerType),
            merchantMrrSelfReportedCents: sent(
              input.merchantMrrSelfReported,
              state.merchantMrrSelfReportedCents,
            ),
          }),
        ]
      : []),
    ...alongside,
  ];
  if (writes.length > 0) {
    await commit(db, accountId, fields, writes as [BatchItem<"sqlite">], trace);
  }
  return { ok: true, fields, state };
}
