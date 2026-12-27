import { eq } from "drizzle-orm";

import { accounts, type Db } from "~/db";
import { syncPlatformCustomerEmail } from "~/lib/billing/platform-customer";

import { applyFeatureSettings } from "./apply.server";
import { applySenderName } from "./apply-sender-voice.server";
import { getAccount, getPrimarySenderConnection } from "./queries.server";
import { asNotificationEmail } from "./setting-input";

export type StartField = "senderName" | "replyToEmail" | "notificationEmail";

export type StartResult = { ok: true } | { ok: false; error: string; field?: StartField };

/**
 * /setup's Start recovering: saves every box on the page, then turns recovery on. The switch is last, so a box that is
 * refused starts nothing. The other customer emails keep what the account has (on, unless it turned one off).
 */
export async function startRecovery(
  env: Env,
  db: Db,
  accountId: string,
  input: Record<StartField, unknown>,
): Promise<StartResult> {
  const alertEmail = asNotificationEmail(input.notificationEmail);
  if (!alertEmail.ok) return { ...alertEmail, field: "notificationEmail" };
  const [account, connection] = await Promise.all([
    getAccount(db, accountId),
    getPrimarySenderConnection(db, accountId),
  ]);
  const sender = await applySenderName(db, accountId, {
    connectionId: connection?.id,
    senderName: input.senderName,
    replyToEmail: input.replyToEmail,
  });
  if (!sender.ok) {
    return { ...sender, field: /reply-to/i.test(sender.error) ? "replyToEmail" : "senderName" };
  }
  await db
    .update(accounts)
    .set({ notificationEmail: alertEmail.value })
    .where(eq(accounts.id, accountId));
  await applyFeatureSettings(db, accountId, {
    winbackNotificationsEnabled: account?.winbackNotificationsEnabled ?? true,
    expiringCardNotificationsEnabled: account?.expiringCardNotificationsEnabled ?? true,
    liveSendsEnabled: true,
  });
  if (
    alertEmail.value &&
    account?.platformStripeCustomerId &&
    alertEmail.value !== account.notificationEmail
  ) {
    await syncPlatformCustomerEmail(env, {
      customerId: account.platformStripeCustomerId,
      email: alertEmail.value,
    });
  }
  return { ok: true };
}
