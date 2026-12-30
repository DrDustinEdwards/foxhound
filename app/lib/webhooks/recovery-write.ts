// The one writer of a recovery. Apart from recovery-handlers.ts so the recovery tick can reach it too.

import { RECOVERABLE_FAILED_PAYMENT_STATUSES } from "~/lib/constants";
import { executeMoneyWrite } from "~/lib/money/execute";
import { buildStopRecoveryBatch } from "~/lib/recovery/manual-action-batches.server";
import { sendRecoveryNotification } from "~/lib/recovery/merchant-notification.server";
import type { RecoveredChargeFee } from "~/lib/recovery/record-recovery";

import { buildRecoverBatch } from "./batches";
import { type WebhookContext, type WebhookOutcome, writeOutcome } from "./handler-context";
import { resolveRecoveryAttribution } from "./lookups";
import { findOneTimeByPaymentIntent } from "./one-time-lookups";

/** A row that has the money, or is still waiting for it. */
const HOLDING_STATUSES: ReadonlySet<string> = new Set([
  "recovered",
  ...RECOVERABLE_FAILED_PAYMENT_STATUSES,
]);

/** No claim and no event when no event reported the payment. */
type RecoveryWriteContext = Pick<WebhookContext, "env" | "accountId" | "idempotencyKey"> &
  Partial<Pick<WebhookContext, "claim" | "event">>;

export interface PaidPayment {
  amountPaidCents: number;
  currency: string;
  recoveredAt: Date;
  chargeFee: RecoveredChargeFee | null;
  /** A DIFFERENT PaymentIntent than the one that failed. */
  paidByPaymentIntentId?: string;
}

/** Attribution is taken as of the moment the customer paid. */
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
    ctx.event?.request?.idempotency_key,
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
  if (applied) {
    await sendRecoveryNotification(env, { accountId, failedPaymentId });
  }
  return writeOutcome(applied);
}

/**
 * Keyed on the payment, so it lands once however often it is found. A paying PaymentIntent that another failure
 * already holds is that one's money: this row is a second attempt at the same purchase, so it stops instead.
 */
export async function recordSettlement(
  env: Env,
  row: { accountId: string; failedPaymentId: string },
  payment: PaidPayment,
): Promise<WebhookOutcome> {
  const { accountId, failedPaymentId } = row;
  const holder = payment.paidByPaymentIntentId
    ? await findOneTimeByPaymentIntent(env, accountId, payment.paidByPaymentIntentId)
    : null;
  if (holder && holder.id !== failedPaymentId && HOLDING_STATUSES.has(holder.status)) {
    const { applied } = await executeMoneyWrite(env, {
      accountId,
      idempotencyKey: `one-time-duplicate:${failedPaymentId}`,
      build: (db) =>
        buildStopRecoveryBatch(db, { accountId, failedPaymentId, now: payment.recoveredAt }),
    });
    return writeOutcome(applied);
  }
  return recordRecovery(
    { env, accountId: row.accountId, idempotencyKey: `one-time-settled:${row.failedPaymentId}` },
    { ...payment, failedPaymentId: row.failedPaymentId },
  );
}
