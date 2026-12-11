// Early fraud warning intents of the connected-account webhook
// (radar.early_fraud_warning.created and .updated). Dispatched from process.ts.

import { and, eq } from "drizzle-orm";
import { earlyFraudWarnings, getDb } from "~/db";
import {
  readWarningCharge,
  sendEarlyFraudWarningNotice,
} from "~/lib/disputes/fraud-warnings.server";
import { errorMessage } from "@dustinedwards/site-runtime/log";

import { buildClaimOnlyBatch, buildWebhookClaim } from "./batches";
import {
  commitBatch,
  type IntentOf,
  type WebhookContext,
  type WebhookOutcome,
  writeOutcome,
} from "./handler-context";
import { resolveDisputedRecovery } from "./lookups";

/**
 * Record the warning, one row per Stripe warning per account, claimed in the same atomic batch as
 * every other webhook side effect. A known warning only has its `actionable` flag moved (by
 * .updated; a late .created changes nothing).
 */
export async function handleEarlyFraudWarning(
  ctx: WebhookContext,
  intent: IntentOf<"early_fraud_warning">,
): Promise<WebhookOutcome> {
  const { env, receivedAt, accountId, connectionId, claim } = ctx;
  const existing = await findWarningId(env, accountId, intent.stripeWarningId);

  let applied: boolean;
  if (existing) {
    applied = await commitBatch(ctx, (db) =>
      intent.created
        ? buildClaimOnlyBatch(db, claim)
        : [
            buildWebhookClaim(db, claim),
            db
              .update(earlyFraudWarnings)
              .set({ actionable: intent.actionable })
              .where(
                and(
                  eq(earlyFraudWarnings.id, existing),
                  eq(earlyFraudWarnings.accountId, accountId),
                ),
              ),
          ],
    );
  } else {
    const charge = await readWarningCharge(env, connectionId, intent.chargeId);
    const paymentIntentId = intent.paymentIntentId ?? charge.paymentIntentId;
    const linked = await resolveDisputedRecovery(env, accountId, connectionId, paymentIntentId);
    const values = {
      id: crypto.randomUUID(),
      accountId,
      stripeConnectionId: connectionId,
      stripeWarningId: intent.stripeWarningId,
      stripeChargeId: intent.chargeId,
      stripePaymentIntentId: paymentIntentId,
      stripeCustomerId: charge.customerId,
      customerEmail: charge.customerEmail,
      customerName: charge.customerName,
      failedPaymentId: linked?.failedPayment.id ?? null,
      fraudType: intent.fraudType,
      actionable: intent.actionable,
      amountCents: charge.amountCents,
      currency: charge.currency,
      createdAt: intent.createdAt,
      receivedAt,
    };
    applied = await commitBatch(ctx, (db) => [
      buildWebhookClaim(db, claim),
      intent.created
        ? db.insert(earlyFraudWarnings).values(values).onConflictDoNothing()
        : db
            .insert(earlyFraudWarnings)
            .values(values)
            .onConflictDoUpdate({
              target: [earlyFraudWarnings.accountId, earlyFraudWarnings.stripeWarningId],
              set: { actionable: intent.actionable },
            }),
    ]);
  }

  // A failed lookup after the commit must not read as done: the merchant's notice would be lost,
  // since a 200 means Stripe never redelivers.
  let warningId = existing;
  if (!warningId) {
    try {
      warningId = await findWarningId(env, accountId, intent.stripeWarningId);
    } catch (err) {
      return {
        status: "error",
        message: `early fraud warning lookup failed: ${errorMessage(err)}`,
      };
    }
  }
  if (warningId) await sendEarlyFraudWarningNotice(env, { accountId, warningId });
  return writeOutcome(applied);
}

async function findWarningId(
  env: Env,
  accountId: string,
  stripeWarningId: string,
): Promise<string | null> {
  const [row] = await getDb(env)
    .select({ id: earlyFraudWarnings.id })
    .from(earlyFraudWarnings)
    .where(
      and(
        eq(earlyFraudWarnings.accountId, accountId),
        eq(earlyFraudWarnings.stripeWarningId, stripeWarningId),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}
