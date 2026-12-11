import { and, eq, gt, isNotNull, isNull, or, type SQL } from "drizzle-orm";

import { getDb, recoveredPayments } from "~/db";

/** Every live recovery under one failed payment matching `condition`; the fee lines hang off these. */
async function liveRecoveryIdsFor(
  env: Env,
  failedPaymentId: string,
  condition: SQL | undefined,
): Promise<string[]> {
  const rows = await getDb(env)
    .select({ id: recoveredPayments.id })
    .from(recoveredPayments)
    .where(
      and(
        eq(recoveredPayments.failedPaymentId, failedPaymentId),
        condition,
        isNull(recoveredPayments.deletedAt),
      ),
    );
  return rows.map((r) => r.id);
}

/** Every recovery stamped disputed for one failed payment. */
export const disputedRecoveryIdsFor = (env: Env, failedPaymentId: string) =>
  liveRecoveryIdsFor(env, failedPaymentId, isNotNull(recoveredPayments.disputedAt));

/** Every live recovery under one failed payment with any refund, full or partial. */
export const refundedRecoveryIdsFor = (env: Env, failedPaymentId: string) =>
  liveRecoveryIdsFor(
    env,
    failedPaymentId,
    or(isNotNull(recoveredPayments.refundedAt), gt(recoveredPayments.refundedCents, 0)),
  );
