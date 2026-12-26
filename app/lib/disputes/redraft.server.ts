// "Draft response" on the dispute page: the same grounded draft intake writes, run again for a dispute that arrived
// without one. It only fills evidence fields that are empty, here and at Stripe, so nothing the merchant wrote is ever
// replaced.

import { getDb } from "~/db";
import { readOverdueInvoice } from "~/lib/billing/overdue";
import { saveDisputeDraft } from "~/lib/disputes/queries.server";
import { readDisputeIntake } from "./context.server";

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
  createdAt: Date;
}

export type RedraftResult =
  | "drafted"
  | "nothing_new"
  | "no_connection"
  | "changed"
  | "bill_overdue";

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
  existing: { id: string; fieldName: string; fieldValue: string; fromStripe: boolean }[],
  now: Date,
): Promise<RedraftResult> {
  if (!dispute.stripeConnectionId) return "no_connection";
  if (await readOverdueInvoice(getDb(env), accountId, dispute.createdAt)) return "bill_overdue";
  const { evidence: drafted } = await readDisputeIntake(env, {
    accountId,
    connectionId: dispute.stripeConnectionId,
    stripeDisputeId: dispute.stripeDisputeId,
    chargeId: dispute.stripeChargeId,
    paymentIntentId: dispute.stripePaymentIntentId,
    customerId: dispute.stripeCustomerId,
    amountCents: dispute.amountCents,
    currency: dispute.currency,
    reason: dispute.reason,
    createdAt: dispute.createdAt,
  });
  const fills = emptyFieldFills(drafted, existing);
  if (fills.length === 0) return "nothing_new";
  const written = await saveDisputeDraft(getDb(env), accountId, dispute.id, existing, fills, now);
  return written ? "drafted" : "changed";
}
