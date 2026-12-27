import { and, eq, inArray, isNull } from "drizzle-orm";

import type { Db } from "~/db";
import { getDb, winBackSequences } from "~/db";
import { DAY_MS } from "~/lib/constants";
import { recordOutcome } from "~/lib/engine/outcomes";

import { WINBACK_STATUS } from "./winback";

/** `exhausted` is included: step 3's own send makes it terminal before the customer can act on that email. */
export const WINBACK_REACTIVATABLE_STATUSES: readonly string[] = [
  WINBACK_STATUS.ACTIVE,
  WINBACK_STATUS.EXHAUSTED,
];

interface WinbackSequenceForReactivation {
  id: string;
  accountId: string;
  amountCents: number | null;
  createdAt: Date;
  status: string;
}

/** Scoped to the webhook's account, so another merchant's metadata value resolves to nothing. */
async function loadReactivatableSequence(
  db: Db,
  accountId: string,
  sequenceId: string,
): Promise<WinbackSequenceForReactivation | null> {
  const rows = await db
    .select({
      id: winBackSequences.id,
      accountId: winBackSequences.accountId,
      amountCents: winBackSequences.amountCents,
      createdAt: winBackSequences.createdAt,
      status: winBackSequences.status,
    })
    .from(winBackSequences)
    .where(and(eq(winBackSequences.id, sequenceId), eq(winBackSequences.accountId, accountId)))
    .limit(1);
  return rows[0] ?? null;
}

/** True when this call took the claim. */
async function claimWinbackReactivation(db: Db, sequenceId: string, now: Date): Promise<boolean> {
  // RETURNING, not a re-read of reactivated_at: two deliveries in one millisecond would both see their own `now`.
  const claimed = await db
    .update(winBackSequences)
    .set({ status: WINBACK_STATUS.REACTIVATED, reactivatedAt: now, resolvedAt: now })
    .where(
      and(
        eq(winBackSequences.id, sequenceId),
        inArray(winBackSequences.status, WINBACK_REACTIVATABLE_STATUSES),
        isNull(winBackSequences.reactivatedAt),
      ),
    )
    .returning({ id: winBackSequences.id });
  return claimed.length === 1;
}

function daysSinceCancel(createdAt: Date, now: Date): number {
  return Math.floor((now.getTime() - createdAt.getTime()) / DAY_MS);
}

/** Idempotent on the sequence. */
function recordReactivationOutcome(
  env: Env,
  sequence: WinbackSequenceForReactivation,
  now: Date,
): Promise<boolean> {
  return recordOutcome(env, {
    accountId: sequence.accountId,
    product: "recovery",
    eventType: "winback_reactivated",
    outcome: "reactivated",
    eventData: {
      amountCents: sequence.amountCents,
      daysSinceCancel: daysSinceCancel(sequence.createdAt, now),
    },
    idempotencyKey: `winback-reactivated:${sequence.id}`,
    outcomeAt: now,
  });
}

export type ReactivationOutcome =
  | { status: "reactivated"; sequenceId: string }
  | { status: "not_found" }
  | { status: "already_handled"; sequenceId: string }
  | { status: "duplicate"; sequenceId: string };

/** Never null, so a refusal and a swallowed failure cannot look alike. */
export async function reactivateWinbackSequence(
  env: Env,
  input: { accountId: string; sequenceId: string; now: Date },
): Promise<ReactivationOutcome> {
  const db = getDb(env);
  const sequence = await loadReactivatableSequence(db, input.accountId, input.sequenceId);
  if (!sequence) return { status: "not_found" };
  if (!WINBACK_REACTIVATABLE_STATUSES.includes(sequence.status)) {
    // A run that died between the claim and the outcome lands here on redelivery: record it (else a no-op).
    if (sequence.status === WINBACK_STATUS.REACTIVATED) {
      await recordReactivationOutcome(env, sequence, input.now);
    }
    return { status: "already_handled", sequenceId: sequence.id };
  }

  const claimed = await claimWinbackReactivation(db, sequence.id, input.now);
  if (!claimed) return { status: "duplicate", sequenceId: sequence.id };

  await recordReactivationOutcome(env, sequence, input.now);

  return { status: "reactivated", sequenceId: sequence.id };
}
