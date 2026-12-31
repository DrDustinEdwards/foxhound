import { appOrigin } from "~/lib/app-origin";
import { and, eq, isNull, sql } from "drizzle-orm";

import { accounts, failedPayments, getDb, recoveredPayments } from "~/db";
import type { Db } from "~/db";
import { processEmailJob } from "~/lib/email/dispatch";
import type { EmailJobResult } from "~/lib/email/dispatch";
import { recoveryFooterNote, type EmailNotice } from "~/lib/email/templates";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import type { AttributionKind } from "~/lib/constants";
import { isBillableAttribution } from "~/lib/recovery/attribution";
import { customerLine } from "~/lib/recovery/payment-kind";
import { errorMessage } from "@dustinedwards/site-runtime/log";

// Reached only after a recovery's money write commits; it only reads and sends.

const RECOVERY_NOTIFY_TEMPLATE = "merchant_recovery_notify";

export const RECOVERY_NOTIFY_FROM_NAME = "Foxhound";

export interface RecoveryNotificationContext {
  accountId: string;
  failedPaymentId: string;
}

export type RecoveryNotificationOutcome =
  | { kind: "sent"; result: EmailJobResult }
  | { kind: "skipped"; reason: "not_found" | "no_recipient" | "disabled" }
  | { kind: "error"; message: string };

interface NotificationData {
  notificationEmail: string;
  customerLabel: string;
  /** What was paid once recovered, else what failed. */
  amountCents: number;
  currency: string;
  declineCategory: string;
  /** Foxhound's own act brought it in, not Stripe's retry or the customer alone. */
  byFoxhound: boolean;
}

/** The currency's own division, so yen is not shown a hundred times too small. */
export function formatNotifyAmount(amountCents: number, currency: string): string {
  return formatMoney(amountCents, currency || "usd");
}

function recoveryNotifySubject(data: {
  amountCents: number;
  currency: string;
  customerLabel: string;
}): string {
  return `Payment recovered: ${formatNotifyAmount(data.amountCents, data.currency)} from ${data.customerLabel}`;
}

function recoveryNotifyBody(data: {
  amountCents: number;
  currency: string;
  customerLabel: string;
  declineCategory: string;
  byFoxhound: boolean;
  paymentUrl: string;
}): EmailNotice {
  const amount = formatNotifyAmount(data.amountCents, data.currency);
  const how = data.byFoxhound ? "Foxhound recovered it automatically" : "The payment went through";
  return {
    title: "Payment recovered.",
    body: [
      `${data.customerLabel} just paid ${amount}. ` +
        `${how} after a ${data.declineCategory} decline.`,
    ],
    action: { label: "View payment", url: data.paymentUrl },
  };
}

export function recoveryNotifyContent(
  data: Omit<NotificationData, "notificationEmail">,
  paymentUrl: string,
  now: Date,
): { fromName: string; subject: string; notice: EmailNotice; footerNote: string } {
  return {
    fromName: RECOVERY_NOTIFY_FROM_NAME,
    subject: recoveryNotifySubject(data),
    notice: recoveryNotifyBody({ ...data, paymentUrl }),
    footerNote: recoveryFooterNote(RECOVERY_NOTIFY_FROM_NAME, now.getUTCFullYear()),
  };
}

interface MerchantNoticeSpec {
  label: string;
  template: string;
  idempotencyPrefix: string;
  enabled: typeof accounts.recoveryNotificationsEnabled;
  content: (
    data: NotificationData,
    paymentUrl: string,
    now: Date,
  ) => ReturnType<typeof recoveryNotifyContent>;
}

/** `accounts.notification_email` only: never an address the merchant did not name for this. */
async function loadNotificationData(
  db: Db,
  ctx: RecoveryNotificationContext,
  enabled: MerchantNoticeSpec["enabled"],
): Promise<NotificationData | { skipped: "not_found" | "no_recipient" | "disabled" }> {
  const [accountRows, paymentRows] = await Promise.all([
    db
      .select({ notificationEmail: accounts.notificationEmail, enabled })
      .from(accounts)
      .where(eq(accounts.id, ctx.accountId))
      .limit(1),
    db
      .select({
        customerName: failedPayments.customerName,
        customerEmail: failedPayments.customerEmail,
        amountCents: sql<number>`coalesce(${recoveredPayments.amountCents}, ${failedPayments.amountCents})`,
        currency: sql<string>`coalesce(${recoveredPayments.currency}, ${failedPayments.currency})`,
        declineCategory: failedPayments.declineCategory,
        attributionKind: recoveredPayments.attributionKind,
      })
      .from(failedPayments)
      .leftJoin(
        recoveredPayments,
        and(
          eq(recoveredPayments.failedPaymentId, failedPayments.id),
          eq(recoveredPayments.accountId, failedPayments.accountId),
          isNull(recoveredPayments.deletedAt),
        ),
      )
      .where(
        and(
          eq(failedPayments.id, ctx.failedPaymentId),
          eq(failedPayments.accountId, ctx.accountId),
        ),
      )
      .limit(1),
  ]);

  const account = accountRows[0];
  const payment = paymentRows[0];
  if (!account || !payment) return { skipped: "not_found" };
  if (!account.notificationEmail) return { skipped: "no_recipient" };
  if (account.enabled === false) return { skipped: "disabled" };

  return {
    notificationEmail: account.notificationEmail,
    customerLabel: customerLine(payment.customerName, payment.customerEmail),
    amountCents: payment.amountCents,
    currency: payment.currency,
    declineCategory: payment.declineCategory,
    byFoxhound: isBillableAttribution(payment.attributionKind as AttributionKind),
  };
}

/** NEVER THROWS. A skip is a named outcome, never confused with a swallowed crash. */
export async function sendMerchantNotice(
  env: Env,
  ctx: RecoveryNotificationContext,
  spec: MerchantNoticeSpec,
): Promise<RecoveryNotificationOutcome> {
  try {
    const data = await loadNotificationData(getDb(env), ctx, spec.enabled);
    if ("skipped" in data) return { kind: "skipped", reason: data.skipped };

    const content = spec.content(
      data,
      `${appOrigin(env)}/recovery/payments/${ctx.failedPaymentId}`,
      new Date(),
    );

    const result = await processEmailJob(env, {
      accountId: ctx.accountId,
      to: data.notificationEmail,
      ...content,
      template: spec.template,
      // Platform-to-merchant mail (EmailAudience).
      audience: "merchant",
      unsubscribeToken: "",
      physicalAddress: "",
      // Stable per payment: the caller reaches this only when the money write applied, which collapses replays.
      idempotencyKey: `${spec.idempotencyPrefix}:${ctx.failedPaymentId}`,
      cronRunId: null,
    });
    return { kind: "sent", result };
  } catch (err) {
    const message = errorMessage(err);
    console.error(
      `${spec.label} notification failed for account ${ctx.accountId} payment ${ctx.failedPaymentId}:`,
      message,
    );
    return { kind: "error", message };
  }
}

export function sendRecoveryNotification(
  env: Env,
  ctx: RecoveryNotificationContext,
): Promise<RecoveryNotificationOutcome> {
  return sendMerchantNotice(env, ctx, {
    label: "recovery",
    template: RECOVERY_NOTIFY_TEMPLATE,
    idempotencyPrefix: "recovery-notify",
    enabled: accounts.recoveryNotificationsEnabled,
    content: recoveryNotifyContent,
  });
}
