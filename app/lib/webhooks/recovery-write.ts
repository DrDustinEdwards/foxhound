// The one writer of a recovery: an invoice's payment, a one-time payment's, and a one-time payment found paid on
// Stripe with no event to claim. Apart from recovery-handlers.ts so the recovery tick can reach it too.

import { executeMoneyWrite } from "~/lib/money/execute";
import { sendRecoveryNotification } from "~/lib/recovery/merchant-notification.server";
import type { RecoveredChargeFee } from "~/lib/recovery/record-recovery";

import { buildRecoverBatch } from "./batches";
import type { WebhookContext, WebhookOutcome } from "./handler-context";
import { resolveRecoveryAttribution } from "./lookups";

/** A webhook's context, or the same without a claim when no event reported the payment. */
type RecoveryWriteContext = Pick<WebhookContext, "env" | "accountId" | "idempotencyKey"> &
  Partial<Pick<WebhookContext, "claim">>;

/** The payment that recovered a failed one. */
export interface PaidPayment {
  amountPaidCents: number;
  currency: string;
  recoveredAt: Date;
  chargeFee: RecoveredChargeFee | null;
  /** A one-time payment paid by a different PaymentIntent than the one that failed: that PaymentIntent's id. */
  paidByPaymentIntentId?: string;
}

/**
 * Record a failed payment as recovered: attribution from its steps as of the moment the customer paid, the money
 * write, then the merchant's notification. Shared by an invoice's payment and a one-time payment's.
 */
export async function recordRecovery(
  ctx: RecoveryWriteContext,
  paid: PaidPayment & { failedPaymentId: string },
): Promise<WebhookOutcome> {
  const { env, accountId, claim, idempotencyKey } = ctx;
  const { failedPaymentId } = paid;
  const { attribution, recoveredByStepId, recoveryMethod } = await resolveRecoveryAttribution(
    env,
    failedPaymentId,
    paid.recoveredAt,
  );
  const { applied } = await executeMoneyWrite(env, {
    accountId,
    idempotencyKey,
    build: (db) =>
      buildRecoverBatch(db, {
        claim,
        accountId,
        failedPaymentId,
        amountPaidCents: paid.amountPaidCents,
        currency: paid.currency,
        recoveredAt: paid.recoveredAt,
        attribution,
        recoveredByStepId,
        recoveryMethod,
        idempotencyKey: failedPaymentId,
        chargeFee: paid.chargeFee,
        paidByPaymentIntentId: paid.paidByPaymentIntentId,
      }),
  });
  // THE MERCHANT NOTIFICATION, after the money write has committed and changing nothing about it.
  if (applied) {
    await sendRecoveryNotification(env, { accountId, failedPaymentId });
  }
  return applied ? { status: "applied" } : { status: "duplicate" };
}

/** Record a one-time payment found paid on Stripe, with no event of its own to claim. Keyed on the payment, so it
 *  lands once however often it is found. */
export function recordSettlement(
  env: Env,
  row: { accountId: string; failedPaymentId: string },
  payment: PaidPayment,
): Promise<WebhookOutcome> {
  return recordRecovery(
    { env, accountId: row.accountId, idempotencyKey: `one-time-settled:${row.failedPaymentId}` },
    { ...payment, failedPaymentId: row.failedPaymentId },
  );
}
