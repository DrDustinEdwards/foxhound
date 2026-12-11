// "Draft response" on the dispute page: the same grounded draft intake writes, run again for a dispute that arrived
// without one. It only fills evidence fields that are empty, so nothing the merchant wrote is ever replaced.

import { getDb } from "~/db";
import { buildEvidenceFacts, draftDisputeEvidence, withStripeFacts } from "~/lib/disputes/evidence";
import { readDisputeProductDescription, saveDisputeDraft } from "~/lib/disputes/queries.server";
import { resolveDisputedRecovery } from "~/lib/webhooks/lookups";
import { mergeEvidence, readDisputeIntakeContext } from "./context.server";

export interface RedraftDispute {
  id: string;
  stripeDisputeId: string;
  stripeChargeId: string;
  stripeCustomerId: string | null;
  stripePaymentIntentId: string | null;
  stripeConnectionId: string | null;
  amountCents: number;
  currency: string;
  reason: string;
}

export type RedraftResult = "drafted" | "nothing_new" | "no_connection" | "changed";

/** The drafted fields that would land: each one whose saved value is missing or blank. Pure. */
export function emptyFieldFills(
  drafted: { fieldName: string; fieldValue: string }[],
  existing: { fieldName: string; fieldValue: string | null }[],
): { fieldName: string; fieldValue: string }[] {
  const filled = new Set(
    existing.filter((e) => (e.fieldValue ?? "").trim() !== "").map((e) => e.fieldName),
  );
  return drafted.filter((f) => f.fieldValue.trim() !== "" && !filled.has(f.fieldName));
}

export async function redraftDisputeEvidence(
  env: Env,
  accountId: string,
  dispute: RedraftDispute,
  existing: { id: string; fieldName: string; fieldValue: string | null }[],
  now: Date,
): Promise<RedraftResult> {
  if (!dispute.stripeConnectionId) return "no_connection";
  const db = getDb(env);
  const linked = await resolveDisputedRecovery(
    env,
    accountId,
    dispute.stripeConnectionId,
    dispute.stripePaymentIntentId,
  );
  const stripeContext = await readDisputeIntakeContext(env, {
    accountId,
    connectionId: dispute.stripeConnectionId,
    stripeDisputeId: dispute.stripeDisputeId,
    chargeId: dispute.stripeChargeId,
    customerId: linked?.failedPayment.stripeCustomerId ?? dispute.stripeCustomerId,
    amountCents: dispute.amountCents,
    currency: dispute.currency,
    reason: dispute.reason,
  });
  const facts = withStripeFacts(
    buildEvidenceFacts(
      linked?.failedPayment ?? null,
      linked?.steps ?? [],
      await readDisputeProductDescription(db, accountId),
    ),
    stripeContext.context,
    dispute.currency,
  );
  const drafted = mergeEvidence(
    stripeContext.evidence,
    await draftDisputeEvidence(env, facts, {
      source: "dispute_evidence",
      accountId,
      relatedId: dispute.stripeDisputeId,
    }),
  );
  const fills = emptyFieldFills(drafted, existing);
  if (fills.length === 0) return "nothing_new";
  const written = await saveDisputeDraft(db, accountId, dispute.id, existing, fills, now);
  return written ? "drafted" : "changed";
}
