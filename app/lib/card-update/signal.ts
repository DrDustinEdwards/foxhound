import { and, eq } from "drizzle-orm";

import type { Db } from "~/db";
import { recoverySteps } from "~/db";

// The card_update attribution signal (read by attribution.ts). An operational write, not a money one.

/** A double submit can race past this harmlessly. */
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
