import type { Db } from "~/db";
import { recoverySteps } from "~/db";
import type { PlannedRecoveryStep } from "~/lib/recovery/schedule";

// Inserts a planned sequence's recovery_steps (plain db.batch, not the money DO). The webhook owns dedup on the
// Stripe event id, so a caller must not invoke intake twice for one failed payment.

/** `result` records steps that will never run, with why. */
export function buildRecoveryStepInserts(db: Db, planned: PlannedRecoveryStep[], result?: string) {
  return planned.map((step) =>
    db.insert(recoverySteps).values({
      failedPaymentId: step.failedPaymentId,
      accountId: step.accountId,
      stepType: step.stepType,
      stepNumber: step.stepNumber,
      scheduledAt: step.scheduledAt,
      result,
    }),
  );
}
