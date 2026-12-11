import { and, eq } from "drizzle-orm";

import type { Db } from "~/db";
import { recoverySteps } from "~/db";

// The card_update attribution signal: a recovery_steps row (stepType "card_update", result "card_updated") written
// on /p/:token once a customer updates their payment method, which findAttributionSignals (attribution.ts) reads. An
// operational write, not a money one, so a plain insert.

/** True if a card_update signal already exists for this failed payment. A double submit can race past it harmlessly. */
export async function hasCardUpdateSignal(db: Db, failedPaymentId: string): Promise<boolean> {
  const rows = await db
    .select({ id: recoverySteps.id })
    .from(recoverySteps)
    .where(
      and(
        eq(recoverySteps.failedPaymentId, failedPaymentId),
        eq(recoverySteps.stepType, "card_update"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export function insertCardUpdateSignal(
  db: Db,
  input: { failedPaymentId: string; accountId: string; occurredAt: Date },
) {
  return db.insert(recoverySteps).values({
    failedPaymentId: input.failedPaymentId,
    accountId: input.accountId,
    stepType: "card_update",
    scheduledAt: input.occurredAt,
    executedAt: input.occurredAt,
    result: "card_updated",
  });
}
